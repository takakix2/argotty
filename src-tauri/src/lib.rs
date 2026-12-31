mod appimage;
mod atomic_io;
mod beta_expiry;
mod board;
// The app itself does not call all of it; the `argotty-board` CLI does.
#[allow(dead_code)]
mod board_doc;
// Shared with `argotty-board`, which asks for and takes the secret.
#[allow(dead_code)]
mod board_handoff;
mod board_image;
mod board_store;
mod dev_log;
mod space_log;
mod repo_guide;
mod config;
mod git_status;
mod git_view;
mod links;
mod memory;
#[cfg(target_os = "linux")]
mod pane_scope;
mod plugins;
mod profile_sync;
mod profiles;
mod space;
// Shared with `argotty-space`, which leaves the requests the app reads.
#[allow(dead_code)]
mod space_fs;
pub mod pty;
mod terminal_io;
mod ui_state;
mod window_size;
mod updater;
mod user_themes;
mod effect_files;
mod background_images;
#[cfg(test)]
mod tests;
use tauri::Manager;

/// The one lock that serializes tests touching the process-wide env / cwd.
///
/// A per-module lock would not serialize: separate `Mutex`es do not wait for each other.
/// Readers must take it too (a lock only writers take does not protect readers).
/// `spawn` is a reader as well: `CommandBuilder` copies the whole `environ` for the child, so spawning while another
/// test is in `set_var` can make an existing `/bin/sh` fail with `No such file or directory` (`pty::tests`, only in
/// parallel). The Windows `pty::tests` spawn children too, so this exists for tests on every platform.
#[cfg(test)]
pub(crate) static TEST_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Resize the frameless desktop window, clamped to the current monitor.
/// Growing the window to keep cols×rows when the font changes can push it off screen, and without a title bar it is
/// then hard to operate. JS `window.screen` is unreliable in a webview, so clamp with the monitor information on the
/// Rust side (no permission needed). `w` / `h` are logical px.
/// It moves the main window (not the caller): "reset" of the startup size is pressed from the settings window.
#[tauri::command]
fn resize_window_clamped(app: tauri::AppHandle, w: f64, h: f64) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    set_size_clamped(&window, w, h);
}

/// Shrink to fit the screen and apply the size (shared by restore at startup and [Reset]).
/// Right after startup the window is not on screen yet and may have no `current_monitor`; measure with the primary one then.
pub(crate) fn set_size_clamped(window: &tauri::WebviewWindow, w: f64, h: f64) {
    let monitor = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten());
    let (cw, ch) = clamp_to_monitor(w, h, monitor.as_ref());
    let _ = window.set_size(tauri::LogicalSize::new(cw, ch));
}

/// Size that fits the screen (logical px). Without a screen, only the minimum applies.
pub(crate) fn clamp_to_monitor(w: f64, h: f64, monitor: Option<&tauri::Monitor>) -> (f64, f64) {
    let (mut cw, mut ch) = (w.max(480.0), h.max(320.0));
    if let Some(mon) = monitor {
        let size = mon.size(); // PhysicalSize
        let scale = mon.scale_factor();
        // to logical px, leaving margin per axis for menu bar / Dock / taskbar (more vertically)
        let max_w = (size.width as f64 / scale - 24.0).max(480.0);
        let max_h = (size.height as f64 / scale - 96.0).max(320.0);
        cw = cw.min(max_w).max(480.0);
        ch = ch.min(max_h).max(320.0);
    }
    (cw, ch)
}

/// `kill`, Ctrl+C and the hang-up of the terminal it was started from end the app as closing its
/// window does, through `RunEvent::Exit`. By default the signal ends the process before any of that
/// runs, and inside an AppImage the WebKit helpers then outlive the mount and fault with SIGBUS.
#[cfg(unix)]
fn end_on_signal(app: &tauri::AppHandle) {
    use tokio::signal::unix::{signal, SignalKind};
    for kind in [SignalKind::terminate(), SignalKind::interrupt(), SignalKind::hangup()] {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(mut arrived) = signal(kind) else {
                return;
            };
            if arrived.recv().await.is_some() {
                app.exit(0);
            }
        });
    }
}

#[cfg(not(unix))]
fn end_on_signal(_app: &tauri::AppHandle) {}

pub fn run() {
    // First, while the descriptors the AppImage runtime handed over are the only ones (`appimage.rs`).
    #[cfg(target_os = "linux")]
    appimage::stop_passing_on_descriptors();
    tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_drag::init())
        .plugin(tauri_plugin_clipboard_x::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|_app| {
            // One line in the journal per start, so the version each run had can be read back.
            eprintln!("[argotty] start: version={}", env!("CARGO_PKG_VERSION"));
            end_on_signal(_app.handle());
            // Before the space syncs, so the samples are there on the first run (`background_images.rs`).
            if let Some(Err(e)) = config::argo_config_dir().map(|d| background_images::add_samples(&d)) {
                eprintln!("[argotty] the sample background pictures were not added: {e}");
            }
            if let Some(Err(e)) = config::argo_config_dir().map(|d| effect_files::add_samples(&d)) {
                eprintln!("[argotty] could not add the sample effects: {e}");
            }
            // Desktop window decorations:
            // - macOS: keep the native window and make only the title bar transparent with titleBarStyle=Transparent
            //   (tauri.conf.json); rounded corners, shadow and traffic lights stay native (no private API).
            // - Windows / Linux: frameless with our own chip (right). Win11 rounds corners via DWM.
            // The config has decorations=true, removed at runtime only off macOS.
            #[cfg(not(target_os = "macos"))]
            {
                if let Some(win) = _app.get_webview_window("main") {
                    let _ = win.set_decorations(false);
                }
            }

            // Linux (WebKitGTK): restore passing the text being composed (IME preedit) to the page.
            //
            // wry unconditionally calls `set_enable_preedit(false)` when creating a webview (`set_webview_settings` in
            // `wry/src/webkitgtk/mod.rs`, to avoid a misplaced fcitx candidate window on old webkit2gtk, tauri#5986). With it
            // off, `compositionstart/update/end` never reach the page: on Wayland with fcitx5, committed characters piled up
            // instead of disappearing, and text being composed was not inline or underlined.
            // An opt-in upstream PR (wry 1724, unmerged) says the misplacement does not occur with webkit2gtk 2.50 or later.
            // This runs after wry (setup comes after webview creation), so `true` wins. The macOS corner rounding above relies
            // on the same order.
            #[cfg(target_os = "linux")]
            {
                if let Some(win) = _app.get_webview_window("main") {
                    let _ = win.with_webview(|webview| {
                        use webkit2gtk::{InputMethodContextExt, WebViewExt};
                        match webview.inner().input_method_context() {
                            Some(ctx) => {
                                ctx.set_enable_preedit(true);
                                eprintln!("[argotty] setup: IME preedit enabled (overrides wry's set_enable_preedit(false))");
                            }
                            None => eprintln!("[argotty] setup: no input method context; preedit left as wry set it"),
                        }
                    });
                }
            }

            // macOS: the native window rounds all 4 corners of the frame, but the WKWebView layer in front draws the bottom edge
            // square, so the bottom two corners look square (tauri#9287, tauri#14165). Set cornerRadius on the WKWebView layer to
            // match. It applies to all 4 corners, but the top two are covered by the transparent title bar and traffic lights,
            // so double rounding is harmless (and the flipped coordinate system does not matter).
            #[cfg(target_os = "macos")]
            {
                use objc2::msg_send;
                use objc2::runtime::AnyObject;
                if let Some(win) = _app.get_webview_window("main") {
                    let _ = win.with_webview(|webview| unsafe {
                        let wk = webview.inner() as *mut AnyObject;
                        if !wk.is_null() {
                            let _: () = msg_send![wk, setWantsLayer: true];
                            let layer: *mut AnyObject = msg_send![wk, layer];
                            if !layer.is_null() {
                                // macOS window corner radius is about 10pt, matching the frame
                                let _: () = msg_send![layer, setCornerRadius: 10.0f64];
                                let _: () = msg_send![layer, setMasksToBounds: true];
                            }
                        }
                    });
                }
            }

            // On the first run, start with the board open (to show the intro, `ui_state.rs`). Decide before any file is written.
            if ui_state::open_board_on_first_run() {
                eprintln!("[argotty] first run: opening the board");
            }
            // ConfigOrchestrator: load `~/.argo/config.toml`.
            let orchestrator = config::ConfigOrchestrator::new();

            _app.manage(orchestrator);
            // Carry the board's open state and width from `config.toml` to `state.toml` (first time only). Saving settings drops
            // those two lines from `config.toml`, so do this before any save.
            let _ = ui_state::load_ui_state();
            // Apply the remembered window size before showing the window (Linux, adding the shadow, `window_size.rs`).
            // On other platforms it is applied after the page loads (`apply_startup_window_size`).
            if let (Some(size), Some(window)) = (ui_state::startup_window_size(), _app.get_webview_window("main")) {
                window_size::apply_before_showing(&window, size);
            }
            _app.manage(pty::PtyManager::default());
            _app.manage(updater::UpdateState::default());
            _app.manage(plugins::PluginRuntime::default());
            updater::check_at_launch(_app.handle().clone());
            // Claude's memory syncs while the app runs, where this computer has it set up (`memory.rs`).
            _app.manage(memory::Memory::default());
            let handle = _app.handle().clone();
            std::thread::spawn(move || memory::start(&handle));

            // Match the WebView background to the saved theme.
            // This is too late for the very first frame at startup (the `backgroundColor` in `tauri.conf.json`, which wry
            // lays down on creation, covers the default dark theme). It matters when the background shows later (e.g. on redraw).
            {
                let ui_theme = _app
                    .state::<config::ConfigOrchestrator>()
                    .get()
                    .ui_theme
                    .clone();
                config::apply_webview_background(_app.handle(), &ui_theme);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            dev_log::argotty_dev_log,
            beta_expiry::app_build_epoch,
            beta_expiry::os_version,
            beta_expiry::beta_expiry_status,
            config::load_app_config,
            config::save_app_config,
            config::preview_app_config,
            config::config_file_exists,
            background_images::save_background_image,
            background_images::get_background_image,
            background_images::list_background_images,
            background_images::background_images_stamp,
            plugins::list_plugins,
            plugins::read_plugin,
            plugins::report_plugins,
            plugins::reload_plugins,
            profiles::list_profiles,
            profiles::profiles_stamp,
            profiles::profiles_reconcile,
            profiles::switch_profile,
            profiles::save_profile_as,
            profiles::rename_profile,
            profiles::delete_profile,
            profile_sync::sync_read_profiles,
            profile_sync::sync_apply,
            profile_sync::sync_read_state,
            profile_sync::sync_write_state,
            space::space_read_state,
            space::space_write_state,
            space::space_scan,
            space::space_dir_path,
            space::space_copy_in,
            space::space_write_note,
            space::space_remove,
            space::space_rename,
            space::space_set_aside,
            space::space_open,
            space::space_reveal,
            space::space_rename_dir,
            space::space_mkdir,
            space::space_new_note,
            space::space_move,
            space::space_copy,
            space::space_remove_dir,
            space::space_empty_dirs,
            space::space_move_in,
            space::space_clipboard_is_cut,
            space::space_log,
            space::space_take_requests,
            space::space_upload,
            space::space_download,
            ui_state::load_ui_state,
            ui_state::save_ui_state,
            ui_state::remember_window_size,
            window_size::main_window_size,
            window_size::apply_startup_window_size,
            ui_state::startup_window_size,
            user_themes::list_user_themes,
            user_themes::user_themes_stamp,
            effect_files::list_effect_files,
            effect_files::effect_files_stamp,
            pty::pty_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_close,
            pty::pty_exists,
            pty::pty_cwd,
            resize_window_clamped,
            links::open_link,
            git_status::git_status,
            git_view::git_changes,
            git_view::git_file_diff,
            git_view::git_log,
            git_view::git_show,
            git_view::board_issues,
            git_view::git_stamp,
            git_view::open_issue,
            updater::update_status,
            updater::check_update,
            updater::install_update,
            board::board_load,
            board::board_save,
            board::board_stamp,
            board::board_slot,
            board::board_render,
            board::board_image,
            board::board_image_stamps,
            board::board_handoff_state,
            board::board_handoff_put,
            board::board_handoff_decline,
            board::repo_guide_plan,
            board::repo_guide_write,
            memory::memory_overview,
            memory::memory_projects,
            memory::memory_add,
            memory::memory_stop,
            memory::memory_phrase,
            memory::memory_resume,
            memory::memory_logout,
            memory::memory_delete,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // Every way out comes through here (the window's close, the last pane's exit, a signal).
            // The last changes to Claude's memory leave before the process does.
            if let tauri::RunEvent::Exit = event {
                memory::stop(_app);
            }
            // Paired with stop_passing_on_descriptors: without it the helpers fault with SIGBUS.
            #[cfg(target_os = "linux")]
            if let tauri::RunEvent::Exit = event {
                appimage::end_web_helpers();
            }
        });
}
