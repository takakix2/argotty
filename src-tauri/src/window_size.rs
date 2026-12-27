//! Measures and applies the main window's size with the same ruler (`src/windowSize.ts` remembers it
//! and stores it in `state.toml`).
//!
//! On Wayland (GNOME), measuring with tao's `inner_size()` (the page's `innerSize()` gives the same) and
//! applying with `set_size()` (GTK's `gtk_window_resize`) drifts on every round trip: GTK3 draws the
//! window shadow and border itself (CSD), tao's `inner_size()` includes them, but `gtk_window_resize`
//! takes the size without them (tao issues 929 and 1464, plugins-workspace issue 3553). So on Linux GTK is asked
//! directly (`gtk_window_get_size`, the same ruler as applying). Even so, a size applied before showing
//! comes out smaller by the shadow (52px), so that is added when applying (`apply_before_showing`).

use tauri::Manager;

/// The main window's size (logical px). `None` while maximized, fullscreen or minimized (not remembered then).
#[tauri::command]
pub fn main_window_size(app: tauri::AppHandle) -> Option<(u32, u32)> {
    let window = app.get_webview_window("main")?;
    if window.is_maximized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return None;
    }
    let got = measure(&window).filter(|&(w, h)| w > 0 && h > 0)?;
    Some(settle_first_measure(&window, got))
}

#[cfg(target_os = "linux")]
fn measure(window: &tauri::WebviewWindow) -> Option<(u32, u32)> {
    use gtk::prelude::GtkWindowExt;
    // GTK sizes are logical px (GTK handles the scale), the unit `gtk_window_resize` takes.
    let (w, h) = window.gtk_window().ok()?.size();
    Some((u32::try_from(w).ok()?, u32::try_from(h).ok()?))
}

#[cfg(not(target_os = "linux"))]
fn measure(window: &tauri::WebviewWindow) -> Option<(u32, u32)> {
    let scale = window.scale_factor().ok()?;
    let size = window.inner_size().ok()?;
    Some(((f64::from(size.width) / scale).round() as u32, (f64::from(size.height) / scale).round() as u32))
}

/// Whether the remembered size is applied before showing the window. Yes on Linux. Other platforms are
/// unverified (they apply it after the page loads, `apply_startup_window_size`).
pub const APPLY_BEFORE_SHOWING: bool = cfg!(target_os = "linux");

/// The remembered size applied before showing in this run (checked once, at the first measurement).
static APPLIED: std::sync::Mutex<Option<crate::ui_state::WindowSize>> = std::sync::Mutex::new(None);

/// Largest difference believed (logical px); more means someone resized before the measurement, etc.
const MAX_PAD: i32 = 200;

/// From setup (before showing the window): applies the remembered size plus the padding.
///
/// On Wayland with GNOME a `gtk_window_resize` before showing is taken as including the shadow (52px):
/// once shown, GTK reports 52px less in both directions, and applying on `map` or the first
/// `configure-event` behaves the same. So the padding is added, and corrected and remembered at the first
/// measurement if wrong.
pub fn apply_before_showing(window: &tauri::WebviewWindow, size: crate::ui_state::WindowSize) {
    if !APPLY_BEFORE_SHOWING {
        return;
    }
    let want = (f64::from(size.w) + f64::from(size.pad_w), f64::from(size.h) + f64::from(size.pad_h));
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten());
    let applied = crate::clamp_to_monitor(want.0, want.1, monitor.as_ref());
    let _ = window.set_size(tauri::LogicalSize::new(applied.0, applied.1));
    // If it was shrunk to fit the screen, do not check (the difference cannot be measured).
    if applied == want {
        *APPLIED.lock().unwrap_or_else(|e| e.into_inner()) = Some(size);
    }
}

/// At the first measurement: if the size is not what was applied, correct and remember the padding, and
/// fix the current window. The pure part is [`corrected_pad`].
fn settle_first_measure(window: &tauri::WebviewWindow, got: (u32, u32)) -> (u32, u32) {
    let Some(want) = APPLIED.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return got;
    };
    let Some((pad_w, pad_h)) = corrected_pad(&want, got) else {
        return got;
    };
    crate::ui_state::remember_pad(pad_w, pad_h);
    // A resize after showing does not drift, so fix the current window now (moves only the first time,
    // when the padding was unknown).
    crate::set_size_clamped(window, f64::from(want.w), f64::from(want.h));
    (want.w, want.h)
}

/// Corrects the padding (pure): `None` if the wanted and actual sizes agree (current padding is right).
/// Also `None` if the difference is too large (someone resized before the measurement; not believed).
pub(crate) fn corrected_pad(want: &crate::ui_state::WindowSize, got: (u32, u32)) -> Option<(i32, i32)> {
    let dw = want.w as i32 - got.0 as i32;
    let dh = want.h as i32 - got.1 as i32;
    if dw.abs() <= 1 && dh.abs() <= 1 {
        return None;
    }
    let (pad_w, pad_h) = (want.pad_w + dw, want.pad_h + dh);
    if !(0..=MAX_PAD).contains(&pad_w) || !(0..=MAX_PAD).contains(&pad_h) {
        return None;
    }
    Some((pad_w, pad_h))
}

/// From the page (once at startup): applies the remembered size. Does nothing where it was applied before showing.
#[tauri::command]
pub fn apply_startup_window_size(app: tauri::AppHandle) {
    if APPLY_BEFORE_SHOWING {
        return;
    }
    if let (Some(size), Some(window)) = (crate::ui_state::startup_window_size(), app.get_webview_window("main")) {
        crate::set_size_clamped(&window, f64::from(size.w), f64::from(size.h));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui_state::WindowSize;

    fn want(w: u32, h: u32, pad: i32) -> WindowSize {
        WindowSize { w, h, cols: None, rows: None, pad_w: pad, pad_h: pad }
    }

    #[test]
    fn the_first_start_learns_the_pad() {
        // Applying 1100 × 800 without knowing the padding gave 1048 × 748.
        assert_eq!(corrected_pad(&want(1100, 800, 0), (1048, 748)), Some((52, 52)));
    }

    #[test]
    fn a_right_pad_changes_nothing() {
        assert_eq!(corrected_pad(&want(1100, 800, 52), (1100, 800)), None);
        assert_eq!(corrected_pad(&want(1100, 800, 52), (1101, 799)), None);
    }

    #[test]
    fn a_wrong_pad_is_corrected_both_ways() {
        assert_eq!(corrected_pad(&want(1100, 800, 60), (1108, 808)), Some((52, 52)));
        assert_eq!(corrected_pad(&want(1100, 800, 40), (1088, 788)), Some((52, 52)));
    }

    #[test]
    fn a_difference_out_of_range_is_not_believed() {
        assert_eq!(corrected_pad(&want(1100, 800, 0), (700, 500)), None);
        assert_eq!(corrected_pad(&want(1100, 800, 0), (1300, 900)), None);
    }
}
