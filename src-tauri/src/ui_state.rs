//! State (`~/.argo/state.toml`): things that change as the app is used, not settings.
//!
//! Whether the board is open and how wide it is, and the main window's size (restored at startup,
//! `window`). They change on every toggle or drag, so they live apart from the settings you choose
//! (`config.toml`): switching profiles or syncing between computers leaves state alone.
//!
//! The file is read every time (no copy in memory). Only the main window owns it; the settings window
//! does not touch it.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiState {
    /// Whether the board (right sidebar, `BOARD.md`) is open (`src/board.ts`).
    #[serde(default)]
    pub board_open: bool,
    /// Board width (CSS px).
    #[serde(default = "default_board_width")]
    pub board_width: u32,
    /// Size of the main window (logical px). Rust applies it at startup before showing the window
    /// (setup in `lib.rs`); without it the default in `tauri.conf.json` is used. It is kept here rather
    /// than in the page's localStorage, which would resize only after the page had loaded.
    /// Only [`remember_window_size`] writes it: [`save_ui_state`] (the two board fields) comes from a
    /// page that does not hold this field, so the value in the file is kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowSize>,
}

/// Window size. `cols` / `rows` are the selected pane's size when it was remembered, for display in
/// settings only (`w` / `h` are what is restored).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WindowSize {
    pub w: u32,
    pub h: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cols: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rows: Option<u32>,
    /// Extra added when applying before the window shows (logical px, Linux), measured and corrected
    /// on every start (`window_size.rs`). It is the client-side decoration shadow (e.g. 52 on Wayland
    /// with GNOME), not part of the usable size.
    #[serde(default, rename = "padW", skip_serializing_if = "is_zero")]
    pub pad_w: i32,
    #[serde(default, rename = "padH", skip_serializing_if = "is_zero")]
    pub pad_h: i32,
}

fn is_zero(v: &i32) -> bool {
    *v == 0
}

/// Values too small (broken or hand-written) are not applied; same minimum as `minWidth` / `minHeight`
/// in `tauri.conf.json`.
pub const MIN_W: u32 = 480;
pub const MIN_H: u32 = 320;

fn default_board_width() -> u32 {
    420
}

impl Default for UiState {
    fn default() -> Self {
        Self {
            board_open: false,
            board_width: default_board_width(),
            window: None,
        }
    }
}

fn state_path() -> Option<PathBuf> {
    crate::config::argo_config_dir().map(|d| d.join("state.toml"))
}

/// Reads the state. Without `state`, the two fields that used to live in `config` (`boardOpen` /
/// `boardWidth` in `config.toml`) are carried over and written to `state` at once: `config.toml`
/// loses them at the next settings save, so they must be copied first.
///
/// If `state` exists but cannot be read (broken), start from defaults without looking at `config`.
fn load_in(state: &Path, config: Option<&Path>) -> UiState {
    match fs::read_to_string(state) {
        Ok(text) => toml::from_str(&text).unwrap_or_else(|e| {
            eprintln!("[state] {} could not be parsed, starting from defaults: {e}", state.display());
            UiState::default()
        }),
        Err(_) => {
            let Some(carried) = config.and_then(carried_from_config) else {
                return UiState::default();
            };
            save_in(state, &carried);
            carried
        }
    }
}

/// The two fields left in `config.toml`; `None` if neither is there.
fn carried_from_config(config: &Path) -> Option<UiState> {
    let table: toml::Table = toml::from_str(&fs::read_to_string(config).ok()?).ok()?;
    let open = table.get("boardOpen").and_then(toml::Value::as_bool);
    let width = table
        .get("boardWidth")
        .and_then(toml::Value::as_integer)
        .and_then(|w| u32::try_from(w).ok());
    if open.is_none() && width.is_none() {
        return None;
    }
    let default = UiState::default();
    Some(UiState {
        board_open: open.unwrap_or(default.board_open),
        board_width: width.unwrap_or(default.board_width),
        window: None,
    })
}

fn save_in(state: &Path, value: &UiState) {
    let text = match toml::to_string_pretty(value) {
        Ok(text) => text,
        Err(e) => {
            eprintln!("[state] Failed to serialize state: {e}");
            return;
        }
    };
    if let Some(parent) = state.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Err(e) = crate::atomic_io::write_atomic(state, text.as_bytes()) {
        eprintln!("[state] Failed to write {}: {e}", state.display());
    }
}

/// On the very first run (neither `state` nor `config`), writes a state with the board open and
/// returns `true`: the board is closed by default, so a new user would never see the empty board's
/// intro (`src/boardIntro.ts`). Must be decided once, at the very start (setup in `lib.rs`): after
/// loading settings or `remember_pad` has written either file it can no longer be told. Does nothing
/// where either file exists.
fn open_board_on_first_run_in(state: &Path, config: Option<&Path>) -> bool {
    if state.exists() || config.is_some_and(Path::exists) {
        return false;
    }
    save_in(state, &UiState { board_open: true, ..UiState::default() });
    true
}

pub fn open_board_on_first_run() -> bool {
    state_path().is_some_and(|s| open_board_on_first_run_in(&s, crate::config::config_path().as_deref()))
}

#[tauri::command]
pub fn load_ui_state() -> UiState {
    match state_path() {
        Some(path) => load_in(&path, crate::config::config_path().as_deref()),
        None => UiState::default(),
    }
}

/// Writes the two board fields, keeping the window size in the file (the page's `uiState` lacks it).
#[tauri::command]
pub fn save_ui_state(state: UiState) {
    if let Some(path) = state_path() {
        save_board_in(&path, &state);
    }
}

fn save_board_in(path: &Path, state: &UiState) {
    let mut next = load_in(path, None);
    next.board_open = state.board_open;
    next.board_width = state.board_width;
    save_in(path, &next);
}

/// Remembers the window size (`None`: reset to default, removing the entry). Board fields are untouched.
#[tauri::command]
pub fn remember_window_size(size: Option<WindowSize>) {
    if let Some(path) = state_path() {
        remember_in(&path, size);
    }
}

fn remember_in(path: &Path, size: Option<WindowSize>) {
    let mut next = load_in(path, None);
    // The page does not know the padding, so keep what the file has (a reset removes the entry and it
    // is measured again).
    let (pad_w, pad_h) = next.window.map_or((0, 0), |w| (w.pad_w, w.pad_h));
    next.window = size.map(|s| WindowSize { pad_w, pad_h, ..s });
    save_in(path, &next);
}

/// Records the padding measured at startup (`window_size.rs`).
pub fn remember_pad(pad_w: i32, pad_h: i32) {
    if let Some(path) = state_path() {
        remember_pad_in(&path, pad_w, pad_h);
    }
}

fn remember_pad_in(path: &Path, pad_w: i32, pad_h: i32) {
    let mut next = load_in(path, None);
    if let Some(w) = next.window.as_mut() {
        w.pad_w = pad_w;
        w.pad_h = pad_h;
        save_in(path, &next);
    }
}

/// The remembered window size (for settings and startup). Sizes that are too small are ignored.
#[tauri::command]
pub fn startup_window_size() -> Option<WindowSize> {
    state_path().and_then(|p| startup_in(&p))
}

fn startup_in(path: &Path) -> Option<WindowSize> {
    load_in(path, None).window.filter(|s| s.w >= MIN_W && s.h >= MIN_H)
}

#[cfg(test)]
#[path = "ui_state/tests.rs"]
mod tests;
