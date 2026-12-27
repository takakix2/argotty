//! Reading and writing the board file (`~/.argo/BOARD.md`) and the per-launch slot: the part that touches
//! neither Tauri nor the settings.
//!
//! Used by both `board.rs` (the Tauri layer) and the `argotty-board` CLI. So neither
//! `tauri` nor `crate::config` is used here; callers pass the path. Within the crate only `atomic_io` and
//! `board_doc` (the section format, itself dependency-free) are used. Why there are stamps, `conflict` and
//! slots is explained at the top of `board.rs`.
//!
//! Every writer queues on `BOARD.md.lock` ([`with_lock`]): both the app's
//! upkeep ([`save_to`]) and the CLI ([`set_section_in_file`]) do read → compare / edit → write as one step
//! under the lock. Without it, another writer slipping between comparing the stamp and writing would be lost.
//! The lock is advisory: it cannot stop writers that do not take it (editors, a plain `cat >>`), which is
//! why the convention is that people do not write and agents use the CLI. The lock is on the `.lock` file, so
//! readers of `BOARD.md` are not disturbed.
use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;

/// File name.
pub const BOARD_FILE: &str = "BOARD.md";

/// Maximum number of slots (beyond it launches share the last one and contend for it; 64 does not happen in practice).
const MAX_SLOTS: u32 = 64;

/// The smallest k of `.board-slot-<k>.lock` in `dir` that could be locked, and the file holding the lock.
/// The lock lasts until the file is closed (the process exits). Without working locks, slot 1.
pub fn take_slot(dir: &Path) -> (u32, Option<File>) {
    if std::fs::create_dir_all(dir).is_err() {
        return (1, None);
    }
    for k in 1..=MAX_SLOTS {
        let Ok(file) = File::options().create(true).truncate(false).write(true).open(dir.join(format!(".board-slot-{k}.lock"))) else {
            return (1, None);
        };
        match file.try_lock() {
            Ok(()) => return (k, Some(file)),
            Err(TryLockError::WouldBlock) => continue,
            Err(TryLockError::Error(_)) => return (1, None),
        }
    }
    (MAX_SLOTS, None)
}

/// Section markers (`<!-- pane:… -->` and `ARGOTTY_PANE`): `shell-N` for slot 1, `shell-N@k` from slot 2.
/// Same rule as `paneMarker` in `src/boardDoc.ts`.
pub fn pane_marker(session_id: &str, slot: u32) -> String {
    if slot <= 1 {
        session_id.to_string()
    } else {
        format!("{session_id}@{slot}")
    }
}

/// The shape passed to the page. Without a file both `text` and `stamp` are empty.
#[derive(Serialize, Debug, PartialEq)]
pub struct BoardDoc {
    text: String,
    stamp: String,
    /// Path shown in the heading (the full `~/.argo/BOARD.md`).
    path: String,
}

/// A value for detecting change (modification time + size). Empty if absent.
pub fn stamp_of(path: &Path) -> String {
    let Ok(meta) = std::fs::metadata(path) else {
        return String::new();
    };
    let modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    format!("{modified}:{}", meta.len())
}

pub fn load_from(path: &Path) -> BoardDoc {
    BoardDoc {
        text: std::fs::read_to_string(path).unwrap_or_default(),
        stamp: stamp_of(path),
        path: path.to_string_lossy().into_owned(),
    }
}

/// How long to wait for the lock. A stuck writer does not hang the waiters: they give up (rc≠0).
const LOCK_WAIT: Duration = Duration::from_secs(2);
const LOCK_POLL: Duration = Duration::from_millis(10);

/// `BOARD.md.lock` next to `BOARD.md`.
fn lock_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(|n| n.to_os_string()).unwrap_or_default();
    name.push(".lock");
    path.with_file_name(name)
}

/// Takes the writers' lock of `path` and runs `f`. `busy` if it cannot be had within [`LOCK_WAIT`].
/// The lock is released when the file is closed (after `f`, or by the OS on a crash).
pub fn with_lock<T>(path: &Path, f: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path(path))
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + LOCK_WAIT;
    loop {
        match lock.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => std::thread::sleep(LOCK_POLL),
            Err(TryLockError::WouldBlock) => return Err("busy".into()),
            Err(TryLockError::Error(e)) => return Err(e.to_string()),
        }
    }
    f()
}

/// Does not write if the stamp differs from `expect` (taken at read time). Returns the new stamp. Compare and write both happen under the lock.
pub fn save_to(path: &Path, text: &str, expect: &str) -> Result<String, String> {
    with_lock(path, || save_unlocked(path, text, expect))
}

fn save_unlocked(path: &Path, text: &str, expect: &str) -> Result<String, String> {
    if stamp_of(path) != expect {
        return Err("conflict".into());
    }
    crate::atomic_io::write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())?;
    Ok(stamp_of(path))
}

/// The CLI's `set`: under the lock, read, replace only section `id` with `body` and write ([`crate::board_doc::set_section`]).
/// The refusal (closed section, heading line, size) is returned as is. Returns the new stamp.
#[allow(dead_code)] // the `argotty-board` CLI calls it
pub fn set_section_in_file(path: &Path, id: &str, body: &str) -> Result<String, String> {
    with_lock(path, || set_unlocked(path, id, body))
}

#[allow(dead_code)]
fn set_unlocked(path: &Path, id: &str, body: &str) -> Result<String, String> {
    let text = match std::fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.to_string()),
    };
    let next = crate::board_doc::set_section(&text, id, body).map_err(|e| e.to_string())?;
    crate::atomic_io::write_atomic(path, next.as_bytes()).map_err(|e| e.to_string())?;
    Ok(stamp_of(path))
}

/// The CLI's `clear`: under the lock, read and empty the body of the open section `id`. Without the section, `Ok(false)` and nothing is written.
#[allow(dead_code)] // the `argotty-board` CLI calls it
pub fn clear_section_in_file(path: &Path, id: &str) -> Result<bool, String> {
    with_lock(path, || {
        let text = match std::fs::read_to_string(path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e.to_string()),
        };
        let Some(next) = crate::board_doc::clear_section(&text, id) else {
            return Ok(false);
        };
        crate::atomic_io::write_atomic(path, next.as_bytes()).map_err(|e| e.to_string())?;
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The CLI can use this file only while it touches neither Tauri nor the settings (see the top).
    /// The only crate modules allowed are `atomic_io` and `board_doc`; `crate::` lines name nothing else.
    #[test]
    fn this_file_stays_out_of_tauri_and_the_config() {
        fn offending(source: &str) -> Vec<&str> {
            source
                .lines()
                .map(str::trim_start)
                .filter(|l| !l.starts_with("//"))
                .filter(|l| {
                    l.contains("tauri::")
                        || l.contains("use tauri")
                        || (l.contains("crate::")
                            && !l.contains("crate::atomic_io::")
                            && !l.contains("crate::board_doc::"))
                })
                .collect()
        }
        // Positive control: the net catches this form.
        assert_eq!(offending("use tauri::AppHandle;\nlet d = crate::config::argo_config_dir();\n").len(), 2);
        assert!(offending("crate::atomic_io::write_atomic(p, b)?;\ncrate::board_doc::set_section(t, i, b)\n").is_empty());
        // The patterns appear only inside this test, so it excludes itself.
        let source = include_str!("board_store.rs");
        let body = &source[..source.find("#[cfg(test)]").expect("tests at the end")];
        assert_eq!(offending(body), Vec::<&str>::new());
    }

    /// A slot is the smallest free number: while held, the next launch takes the next one; released, it can be taken again.
    #[test]
    fn a_second_instance_takes_the_next_slot_and_a_freed_slot_is_taken_again() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (a, fa) = take_slot(dir.path());
        let (b, fb) = take_slot(dir.path());
        assert_eq!((a, b), (1, 2));
        assert!(fa.is_some() && fb.is_some());
        drop(fa);
        let (c, _fc) = take_slot(dir.path());
        assert_eq!(c, 1, "a freed slot is taken again");
        drop(fb);
    }

    /// `writers` threads each write their own section (`shell-<k>`) at the same moment, `rounds` times.
    /// Returns the number of rounds in which a written section was lost.
    fn lost_rounds(rounds: usize, writers: usize, set: fn(&Path, &str, &str) -> Result<String, String>) -> usize {
        let mut lost = 0;
        for _ in 0..rounds {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join(BOARD_FILE);
            let gate = std::sync::Arc::new(std::sync::Barrier::new(writers));
            let handles: Vec<_> = (0..writers)
                .map(|k| {
                    let (path, gate) = (path.clone(), gate.clone());
                    std::thread::spawn(move || {
                        gate.wait();
                        set(&path, &format!("shell-{k}"), &format!("note {k}"))
                    })
                })
                .collect();
            // A writer that is refused has lost its section too. On Windows that is how the unlocked race
            // shows: replacing the file while another writer replaces it fails with "access denied" (os error 5),
            // where unix lets the last rename win silently.
            let mut refused = 0;
            for h in handles {
                if let Err(e) = h.join().unwrap() {
                    eprintln!("set: {e}");
                    refused += 1;
                }
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let kept = (0..writers)
                .filter(|k| crate::board_doc::get_section(&text, &format!("shell-{k}")) == format!("note {k}\n"))
                .count();
            if kept != writers || refused > 0 {
                lost += 1;
            }
        }
        lost
    }

    /// Agents in two panes writing at once lose neither.
    #[test]
    fn writers_at_the_same_moment_all_keep_their_sections() {
        assert_eq!(lost_rounds(20, 8, set_section_in_file), 0);
    }

    /// Positive control: without the lock, the same arrangement loses sections, so the test above can tell.
    #[test]
    fn without_the_lock_the_same_writers_lose_sections() {
        assert!(lost_rounds(20, 8, set_unlocked) > 0, "the race never showed: the test above would not see a loss");
    }

    /// After the CLI has written, the app's upkeep with an old stamp does not erase the CLI's content.
    #[test]
    fn a_heading_upkeep_from_a_stale_read_does_not_drop_what_the_cli_wrote() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(BOARD_FILE);
        let seen = load_from(&path);
        set_section_in_file(&path, "shell-1", "from the agent").unwrap();
        assert_eq!(save_to(&path, "## ① ~ <!-- pane:shell-1 -->\n", &seen.stamp), Err("conflict".to_string()));
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(crate::board_doc::get_section(&text, "shell-1"), "from the agent\n");
    }

    /// While someone holds the lock, a waiter gives up with `busy` rather than hanging.
    #[test]
    fn a_held_lock_ends_in_busy_not_a_hang() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(BOARD_FILE);
        let holder = File::options().create(true).truncate(false).write(true).open(lock_path(&path)).unwrap();
        holder.lock().unwrap();
        let started = Instant::now();
        assert_eq!(set_section_in_file(&path, "shell-1", "x"), Err("busy".to_string()));
        assert!(started.elapsed() < LOCK_WAIT + Duration::from_secs(2));
        drop(holder);
        assert!(set_section_in_file(&path, "shell-1", "x").is_ok());
    }

    #[test]
    fn the_first_slot_keeps_the_old_marker() {
        assert_eq!(pane_marker("shell-3", 1), "shell-3");
        assert_eq!(pane_marker("shell-3", 2), "shell-3@2");
    }

    #[test]
    fn a_missing_file_loads_as_empty() {
        let dir = tempfile::tempdir().unwrap();
        let doc = load_from(&dir.path().join(BOARD_FILE));
        assert_eq!((doc.text.as_str(), doc.stamp.as_str()), ("", ""));
    }

    /// If someone wrote after the read, do not overwrite.
    #[test]
    fn a_save_after_someone_else_wrote_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(BOARD_FILE);
        let first = save_to(&path, "a", "").expect("first write");
        let seen = load_from(&path);
        assert_eq!(seen.stamp, first);
        // Someone (an agent, an editor) wrote. The size changes, so the stamp does.
        std::fs::write(&path, "someone else wrote this").unwrap();
        assert_eq!(save_to(&path, "mine", &seen.stamp), Err("conflict".to_string()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "someone else wrote this");
        // Reading again allows writing.
        let again = load_from(&path);
        assert!(save_to(&path, "mine", &again.stamp).is_ok());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
    }
}
