//! Panes: runs the user's shell (zsh, fish, `$SHELL`, …) on a PTY owned by the app (`portable-pty`).
//!
//! Closing the window ends the shells, and there is no reattach across a restart of the app. Keeping
//! a session alive is left to tools run inside the pane.
//!
//! Tauri commands: `pty_open`, `pty_write`, `pty_resize`, `pty_close`, `pty_exists`. Events:
//! `term-output-{id}`, `pty-exited-{id}`, `pty-foreground-{id}`, `pty-cwd-{id}`.

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::Emitter;
use tokio::sync::{mpsc, Mutex};

// ─── PTY sessions ────────────────────────────────────────────────────────────

/// A command from the frontend to the PTY.
#[derive(Debug)]
enum PtyInput {
    Data(String),
    Resize {
        cols: u16,
        rows: u16,
    },
    /// Asks for this pane's cwd. Only the I/O loop holds the master and the child, so it answers.
    Cwd(tokio::sync::oneshot::Sender<Option<std::path::PathBuf>>),
    Close,
}

/// The session behind one pane.
struct LocalSession {
    /// Sends commands to the I/O loop.
    tx: mpsc::Sender<PtyInput>,
    /// The shell that was started (what `pty_open` returns), kept so that a reattach reports the same name.
    shell: String,
    /// Which I/O loop this entry belongs to.
    ///
    /// The same id can be opened again (typing a shell name after `pty-exited`), so the cleanup of
    /// an old loop removes the entry only when the generation is its own.
    generation: u64,
}

#[derive(Default)]
pub struct PtyManager {
    // frontend session_id (pane) -> session
    sessions: Arc<Mutex<HashMap<String, LocalSession>>>,
}

impl PtyManager {
    /// Number of running shells: what a restart for an update would end (`updater.rs`).
    pub async fn live_count(&self) -> usize {
        self.sessions.lock().await.len()
    }
}

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

mod environment;
mod io_loop;
mod launch;
mod process;

use environment::*;
use io_loop::*;
use launch::*;
use process::*;
pub use launch::{StartIn, DESKTOP_LAUNCH_CARRIED};
pub(crate) use launch::{default_shell, find_in_path, login_path_once};
#[cfg(windows)]
pub(crate) use launch::{carry_the_launch_across_an_update, drop_the_carried_launch};

/// Opens a session running a shell on a PTY inside the app.
///
/// Without `shell`, [`default_shell`] is used. On macOS the shell is a login shell
/// ([`launch_command_for`]), and a name missing from the app's `PATH` is looked up on the login
/// shell's ([`resolve_shell_program`]). An explicit `cwd` wins over `start_in` ([`StartIn`]).
///
/// A live session with the same id is reattached, not replaced: only the size is passed on.
/// This is what happens when only the webview reloads; output keeps arriving under the same event
/// name, though the earlier screen is not replayed here.
///
/// Returns the shell that was started (on reattach, the one started at first), shown in the footer
/// and the pane header.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri injects `app_handle` and `State`, so the arguments cannot be reduced
pub async fn pty_open(
    session_id: String,
    shell: Option<String>,
    cwd: Option<String>,
    start_in: Option<StartIn>,
    cols: Option<u16>,
    rows: Option<u16>,
    app_handle: tauri::AppHandle,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<String, String> {
    let (cols, rows) = (cols.unwrap_or(80), rows.unwrap_or(24));
    let live = pty_manager
        .sessions
        .lock()
        .await
        .get(&session_id)
        .filter(|s| !s.tx.is_closed())
        .map(|s| (s.tx.clone(), s.shell.clone()));
    if let Some((tx, shell)) = live {
        // The terminal may have a different size after a reload, so pass it on.
        let _ = tx.send(PtyInput::Resize { cols, rows }).await;
        return Ok(shell);
    }

    let shell = shell
        .filter(|s| !s.is_empty())
        .unwrap_or_else(default_shell);
    // An explicit `cwd` wins, else `start_in`. A caller without it gets the first-pane rule.
    let inherited = match &start_in {
        Some(StartIn::Inherit {
            session_id: from,
            reported_cwd,
        }) => inherit_dir(
            inherited_cwd(&pty_manager, from).await,
            reported_cwd.as_deref(),
        ),
        _ => None,
    };
    let cwd = cwd.or_else(|| {
        start_dir_for(
            start_in.as_ref().unwrap_or(&StartIn::Launch),
            launched_by_desktop_shell(),
            // Inside an AppImage the cwd is inside the image; the launch directory is in `OWD` (`appimage.rs`).
            crate::appimage::launch_dir(std::env::vars_os(), std::env::current_dir().ok()),
            home_dir(),
            inherited,
        )
        .map(|p| p.display().to_string())
    });
    // Put the app's directory first on the child's `PATH` ([`bundled_bin_path_env`]), after removing
    // what an AppImage added (`appimage.rs`).
    let (env, unset) = pane_env(
        crate::appimage::host_environment(std::env::vars_os()),
        &std::env::var_os("PATH").unwrap_or_default(),
        bundled_bin_path_env,
        // The board marker: `shell-N` in the first window, `shell-N@k` in later ones (`pane_marker`).
        &crate::board::pane_marker(&session_id, crate::board::slot()),
        crate::board::board_file().as_deref(),
        crate::space::space_dir().ok().as_deref(),
    );
    // macOS: add `LANG` from the OS language ([`locale_env`]). On Linux the login session sets it.
    #[cfg(target_os = "macos")]
    let env = {
        let mut env = env;
        let set_in_env = env.clone();
        let lang = tokio::task::spawn_blocking(move || {
            locale_env(
                |k| {
                    set_in_env.iter().any(|(n, v)| n == k && !v.is_empty())
                        || std::env::var_os(k).is_some_and(|v| !v.is_empty())
                },
                apple_locale_once().as_deref(),
                |name| std::path::Path::new("/usr/share/locale").join(name).is_dir(),
            )
        })
        .await
        .map_err(|e| e.to_string())?;
        env.extend(lang);
        env
    };

    // A name is looked up on the child's `PATH` (`portable-pty`), so check the same one, and ask
    // the login shell if needed. That reads its startup files, so keep it off the tokio workers.
    let app_path: std::ffi::OsString = env.iter().find(|(k, _)| k == "PATH").map_or_else(
        || std::env::var_os("PATH").unwrap_or_default(),
        |(_, v)| v.into(),
    );
    let program = {
        let name = shell.clone();
        tokio::task::spawn_blocking(move || {
            let program =
                resolve_shell_program(&name, cfg!(target_os = "macos"), &app_path, login_path_once);
            (shell_is_launchable(&program, &app_path) || !cfg!(target_os = "macos"))
                .then_some(program)
        })
        .await
        .map_err(|e| e.to_string())?
        // Same wording as a failed spawn: the frontend shows it and retries with `$SHELL`.
        .ok_or_else(|| format!("failed to spawn {shell}: not found"))?
    };
    let (launcher, args) = launch_command_for(
        &program,
        cfg!(target_os = "macos"),
        current_user().as_deref(),
    );
    let args: Vec<&str> = args.iter().map(String::as_str).collect();

    let LocalPty {
        master,
        reader,
        writer,
        child,
    } = spawn_local_pty(&launcher, &args, cwd.as_deref(), &env, &unset, cols, rows)?;

    let (tx, rx) = mpsc::channel::<PtyInput>(64);
    let (output_tx, output_rx) = mpsc::channel::<Vec<u8>>(256);
    let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
    // Move the pane's shell into its own systemd scope (`pane_scope.rs`), so that the OOM killer does
    // not take the whole window. Not awaited; if it fails the pane works as before.
    #[cfg(target_os = "linux")]
    if let Some(pid) = child.process_id() {
        let shell = shell.clone();
        tokio::task::spawn_blocking(move || crate::pane_scope::place(pid, generation, &shell));
    }
    // Here there was no entry, or its loop was ending; an old `tx` is dropped with this statement.
    pty_manager.sessions.lock().await.insert(
        session_id.clone(),
        LocalSession {
            tx,
            generation,
            shell: shell.clone(),
        },
    );

    spawn_reader_thread(reader, output_tx);
    let events = TauriEvents::new(app_handle, &session_id);
    let _loop = run_io_loop(
        master,
        writer,
        child,
        rx,
        output_rx,
        events,
        session_id,
        generation,
        pty_manager.sessions.clone(),
    );
    Ok(shell)
}

/// Clones the `tx` out of the table and releases the lock, so that one stuck pane cannot block the
/// input and cleanup of the others while it waits to send.
async fn sender_for(pty_manager: &PtyManager, session_id: &str) -> Option<mpsc::Sender<PtyInput>> {
    pty_manager
        .sessions
        .lock()
        .await
        .get(session_id)
        .map(|s| s.tx.clone())
}

/// The cwd of another pane (`Inherit`). `None` when there is no such pane or no answer within 1 s.
async fn inherited_cwd(pty_manager: &PtyManager, from: &str) -> Option<std::path::PathBuf> {
    let tx = sender_for(pty_manager, from).await?;
    let (reply, answer) = tokio::sync::oneshot::channel();
    tx.send(PtyInput::Cwd(reply)).await.ok()?;
    tokio::time::timeout(std::time::Duration::from_secs(1), answer)
        .await
        .ok()?
        .ok()?
}

/// The pane's current directory, read from the process (`None` when unreadable; always on Windows).
/// `pty-cwd-{id}` arrives only on changes, so a pane reattached after a reload asks here.
#[tauri::command]
pub async fn pty_cwd(
    session_id: String,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<Option<String>, String> {
    Ok(inherited_cwd(&pty_manager, &session_id)
        .await
        .map(|p| p.to_string_lossy().into_owned()))
}

/// Sends input to the PTY.
#[tauri::command]
pub async fn pty_write(
    session_id: String,
    data: String,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<(), String> {
    let tx = sender_for(&pty_manager, &session_id)
        .await
        .ok_or_else(|| format!("No active PTY session: {session_id}"))?;
    tx.send(PtyInput::Data(data))
        .await
        .map_err(|e| e.to_string())
}

/// Passes a terminal resize to the PTY.
#[tauri::command]
pub async fn pty_resize(
    session_id: String,
    cols: u16,
    rows: u16,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<(), String> {
    let tx = sender_for(&pty_manager, &session_id)
        .await
        .ok_or_else(|| format!("No active PTY session: {session_id}"))?;
    tx.send(PtyInput::Resize { cols, rows })
        .await
        .map_err(|e| e.to_string())
}

/// Closes a session (kills the child).
#[tauri::command]
pub async fn pty_close(
    session_id: String,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<(), String> {
    if let Some(tx) = sender_for(&pty_manager, &session_id).await {
        let _ = tx.send(PtyInput::Close).await;
    }
    Ok(())
}

/// Whether a PTY with this id is alive. Used to restore the workspace (`panes.ts`) and to redraw a
/// pane (`session.ts`).
#[tauri::command]
pub async fn pty_exists(
    session_id: String,
    pty_manager: tauri::State<'_, PtyManager>,
) -> Result<bool, String> {
    Ok(sender_for(&pty_manager, &session_id)
        .await
        .is_some_and(|tx| !tx.is_closed()))
}

#[cfg(test)]
#[path = "pty/tests.rs"]
mod tests;
