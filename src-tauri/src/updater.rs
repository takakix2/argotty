//! Auto update: a signed `latest.json` plus Tauri's updater.
//!
//! Installing is always the person's choice. At startup it checks and holds the candidate, and only shows
//! it in the row in Settings → General and on the gear icon (`update-changed`).
//!
//! A terminal-specific point: installing restarts the app and ends every open shell. So `install_update`
//! refuses with `live_sessions:N` while panes are running; the screen confirms and retries with `force`.
//! Sessions held by a separate session tool run inside a pane survive (it owns their PTYs).
//!
//! The public key is in `tauri.conf.json`.
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The found update (held until installed).
#[derive(Default)]
pub struct UpdateState(Mutex<Option<Update>>);

/// The shape handed to the page.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateView {
    /// Current version.
    current: String,
    /// The newer version available (`None` if none).
    available: Option<String>,
    /// Whether this kind of install can replace itself (on Linux only AppImage).
    can_install: bool,
}

/// On Linux only an AppImage can replace itself (`.deb` / `.rpm` belong to the package manager).
fn can_self_update() -> bool {
    !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some()
}

fn view(app: &AppHandle) -> UpdateView {
    let available = app
        .state::<UpdateState>()
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .map(|u| u.version.clone());
    UpdateView {
        current: app.package_info().version.to_string(),
        available,
        can_install: can_self_update(),
    }
}

async fn check(app: &AppHandle) -> Result<UpdateView, String> {
    let found = app
        .updater()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    *app.state::<UpdateState>()
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = found;
    let v = view(app);
    let _ = app.emit("update-changed", v.clone());
    Ok(v)
}

/// Checks once at startup (failures are quiet: not connected or not yet published is normal).
pub fn check_at_launch(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = check(&app).await {
            eprintln!("[updater] could not check for updates: {e}");
        }
    });
}

#[tauri::command]
pub fn update_status(app: AppHandle) -> UpdateView {
    view(&app)
}

#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<UpdateView, String> {
    check(&app).await
}

/// Downloads, installs and restarts. Refuses with `live_sessions:N` if shells are running and not `force`.
#[tauri::command]
pub async fn install_update(app: AppHandle, force: bool) -> Result<(), String> {
    if !can_self_update() {
        return Err("cannot_self_update".into());
    }
    let live = app.state::<crate::pty::PtyManager>().live_count().await;
    if live > 0 && !force {
        return Err(format!("live_sessions:{live}"));
    }
    let update = app
        .state::<UpdateState>()
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take();
    let Some(update) = update else {
        return Err("no_update".into());
    };
    // Windows: the installer starts the next version, which cannot see how this one was started.
    #[cfg(windows)]
    crate::pty::carry_the_launch_across_an_update();
    if let Err(e) = update.download_and_install(|_, _| {}, || {}).await {
        #[cfg(windows)]
        crate::pty::drop_the_carried_launch();
        // The candidate that failed is used up: check again so there is still something to press.
        let _ = check(&app).await;
        return Err(e.to_string());
    }
    // AppImage: start the new image file, not the old binary in the old mount (`appimage.rs`).
    #[cfg(target_os = "linux")]
    let _ = crate::appimage::relaunch(&app);
    app.restart();
}
