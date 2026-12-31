//! Claude Code's memory, kept in step between computers while Argotty runs.
//!
//! The work is the `navii-sync` library's: end-to-end encrypted, on its own server, under the same
//! account as the space. Settings, record and lock are the library's (shared with the `navii-sync`
//! command), so two programs never sync the folder at once.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use navii_sync::{self as sync, Event, Slot};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// How long quitting waits for the last changes to leave.
const FLUSH: Duration = Duration::from_secs(5);
const CHANGED: &str = "memory-changed";

#[derive(Clone, Default, Serialize)]
pub struct Health {
    /// "" (not running) | syncing | ok | problem
    state: &'static str,
    message: String,
}

struct Worker {
    stop: Arc<AtomicBool>,
    /// Closed once the thread has ended.
    ended: Receiver<()>,
}

#[derive(Default)]
pub struct Memory {
    worker: Mutex<Option<Worker>>,
    health: Mutex<Health>,
}

fn show(app: &AppHandle, state: &'static str, message: String) {
    if !message.is_empty() {
        eprintln!("[argotty] memory sync: {state}: {message}");
    }
    *app.state::<Memory>().health.lock().expect("health") = Health { state, message };
    let _ = app.emit(CHANGED, ());
}

fn on_event(app: &AppHandle, event: Event) {
    match event {
        Event::Progress { done, total, .. } => {
            // Not every file: the window reads the whole status on each change.
            if done == total || done % 50 == 1 {
                show(app, "syncing", String::new());
            }
        }
        Event::Synced(report) => match report.problems.first() {
            Some(problem) => show(app, "problem", problem.clone()),
            None => show(app, "ok", String::new()),
        },
        // The notice connection only; rounds go on.
        Event::Offline(message) => show(app, "ok", message),
        Event::Failed(message) => show(app, "problem", message),
    }
}

/// Ends the thread, waiting for its last round. Blocks.
pub fn stop(app: &AppHandle) {
    let worker = app.state::<Memory>().worker.lock().expect("worker").take();
    if let Some(worker) = worker {
        worker.stop.store(true, Ordering::Relaxed);
        // Disconnected or timed out: either way there is nothing more to wait for.
        let _ = worker.ended.recv_timeout(FLUSH);
    }
}

/// Starts keeping the memory folder in step, if this computer has it set up. Blocks.
pub fn start(app: &AppHandle) {
    stop(app);
    if !matches!(sync::configured_folder(Slot::Claude), Ok(Some(_))) {
        return;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let (ending, ended) = mpsc::channel::<()>();
    let (handle, stopped) = (app.clone(), stop.clone());
    std::thread::spawn(move || {
        let _ending = ending;
        // Short at first: a run that was just stopped may still hold the folder.
        let mut wait = 1;
        while !stopped.load(Ordering::Relaxed) {
            if let Err(message) = sync::run(Slot::Claude, stopped.clone(), &mut |event| on_event(&handle, event)) {
                show(&handle, "problem", message);
                for _ in 0..wait {
                    if stopped.load(Ordering::Relaxed) {
                        break;
                    }
                    std::thread::sleep(Duration::from_secs(1));
                }
                wait = (wait * 2).min(30);
            }
        }
    });
    *app.state::<Memory>().worker.lock().expect("worker") = Some(Worker { stop, ended });
}

/// The library blocks, and its HTTP client may not live on the async runtime.
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct Overview {
    /// None: not set up on this computer.
    status: Option<sync::Status>,
    /// The account whose log-out stopped it here.
    paused: Option<String>,
    health: Health,
}

#[tauri::command]
pub async fn memory_overview(app: AppHandle) -> Result<Overview, String> {
    blocking(move || {
        let health = app.state::<Memory>().health.lock().expect("health").clone();
        Ok(Overview { status: sync::status(Slot::Claude)?, paused: sync::paused()?, health })
    })
    .await
}

#[tauri::command]
pub async fn memory_projects() -> Result<sync::claude::Projects, String> {
    blocking(sync::claude::projects).await
}

#[derive(Default, Serialize)]
pub struct Added {
    /// Nothing was set up: the account's recovery phrase has to be typed.
    needs_phrase: bool,
    /// The recovery phrase, when it was made just now.
    made: Option<String>,
}

/// Signs the library in (its keys come from the password), links the chosen projects to the one
/// folder and keeps that folder in step.
#[tauri::command]
pub async fn memory_add(
    app: AppHandle,
    email: String,
    password: String,
    ids: Vec<String>,
    phrase: Option<String>,
) -> Result<Added, String> {
    blocking(move || {
        stop(&app);
        let added = add(&email, &password, &ids, phrase);
        start(&app);
        added
    })
    .await
}

fn add(email: &str, password: &str, ids: &[String], phrase: Option<String>) -> Result<Added, String> {
    // What another account left here would not open.
    if sync::signed_in_as()?.is_some_and(|before| !before.eq_ignore_ascii_case(email)) {
        sync::logout()?;
    }
    if !matches!(sync::login(email, password, false)?, sync::SignIn::Done(_)) {
        return Err("EMAIL_NOT_VERIFIED".into());
    }
    let mut added = Added::default();
    if sync::configured_folder(Slot::Claude)?.is_some() {
        sync::claude_link(ids)?;
        return Ok(added);
    }
    let folder = sync::claude_link(ids)?;
    let mut setup = sync::setup(Slot::Claude, &folder, sync::DEFAULT_SERVER)?;
    let first = setup.first();
    match phrase {
        Some(phrase) => {
            if !setup.join(phrase.trim())? {
                return Err("WRONG_PHRASE".into());
            }
        }
        None if setup.needs_phrase() => added.needs_phrase = true,
        None if setup.joining() => setup.join_saved()?,
        None => {
            let phrase = setup.create()?;
            added.made = first.then_some(phrase);
        }
    }
    Ok(added)
}

/// Stops syncing on this computer. The files and the links stay.
#[tauri::command]
pub async fn memory_stop(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        stop(&app);
        let stopped = sync::claude_stop();
        match stopped {
            Ok(()) => show(&app, "", String::new()),
            Err(_) => start(&app),
        }
        stopped
    })
    .await
}

#[tauri::command]
pub async fn memory_phrase() -> Result<String, String> {
    blocking(sync::recovery_phrase).await
}

/// With the app's log-in: goes on where a log-out of this same account stopped. False: nothing waits for it.
#[tauri::command]
pub async fn memory_resume(app: AppHandle, email: String, password: String) -> Result<bool, String> {
    blocking(move || {
        if !sync::paused()?.is_some_and(|waiting| waiting.eq_ignore_ascii_case(&email)) {
            return Ok(false);
        }
        stop(&app);
        show(&app, "syncing", String::new());
        let resumed = sync::login(&email, &password, false).and_then(|_| sync::claude_resume());
        match &resumed {
            Ok(()) => start(&app),
            Err(message) => show(&app, "problem", message.clone()),
        }
        resumed.map(|()| true)
    })
    .await
}

/// With the app's log-out.
#[tauri::command]
pub async fn memory_logout(app: AppHandle) -> Result<(), String> {
    blocking(move || {
        stop(&app);
        sync::pause()?;
        show(&app, "", String::new());
        Ok(())
    })
    .await
}

/// With the app's account deletion, before the sign-in itself goes.
#[tauri::command]
pub async fn memory_delete(app: AppHandle, email: String, id_token: String) -> Result<(), String> {
    blocking(move || {
        stop(&app);
        if let Err(e) = sync::delete_server_data(&id_token) {
            start(&app);
            return Err(e);
        }
        sync::forget_paused(&email)?;
        show(&app, "", String::new());
        Ok(())
    })
    .await
}
