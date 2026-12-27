//! The board handoff: an agent asks for a secret (API key, token), the person pastes it into a box on the
//! board, and the agent takes it. The key does not pass through a chat log: it goes from the person to the
//! `--into` file or the `--stdout` pipe, and the agent only learns that it arrived.
//!
//! It is never written to `BOARD.md`. It lives in `handoff/` next to the board file (folder 0700, files
//! and temporaries 0600 on Unix). A value is accepted only while the pane has asked ([`put`]).
//!
//! Files, per pane:
//! - `<p>.ask`: the request (its content is the label); the page shows the box while it exists
//! - `<p>.value`: the pasted secret, removed when taken ([`take`])
//! - `<p>.declined`: the person declined; removed once the agent reads it
//! - `<p>.taken`: when it was taken (Unix seconds), so the page can show "received"
//!
//! The board CLI includes this file with `#[path]`, so it uses neither `tauri` nor `crate::`.
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;

/// Name of the folder next to the board file.
pub const HANDOFF_DIR: &str = "handoff";
/// Upper size of a secret (enough for certificates and JSON keys; unbounded pastes are refused).
pub const MAX_VALUE: usize = 64 * 1024;
/// Upper length of a label (characters).
pub const MAX_LABEL: usize = 200;

/// `handoff/` next to the board file (`~/.argo/BOARD.md`).
pub fn dir_for_board(board_file: &Path) -> PathBuf {
    board_file.parent().unwrap_or_else(|| Path::new(".")).join(HANDOFF_DIR)
}

/// The pane marker (`shell-3` / `shell-3@2`) becomes a file name, so restrict its characters (no `../`).
pub fn valid_pane(pane: &str) -> bool {
    !pane.is_empty()
        && pane.len() <= 64
        && !pane.starts_with('.')
        && pane.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '@' | '.'))
}

fn path_of(dir: &Path, pane: &str, kind: &str) -> Result<PathBuf, String> {
    if !valid_pane(pane) {
        return Err(format!("not a pane id: {pane:?}"));
    }
    Ok(dir.join(format!("{pane}.{kind}")))
}

fn ensure_dir(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    Ok(())
}

/// Replaces in one step with a file only the owner can read (temp file created 0600, written, renamed).
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().ok_or("no file name")?.to_string_lossy().into_owned();
    let tmp = path.with_file_name(format!(".{name}.{}.tmp", std::process::id()));
    let result = (|| -> std::io::Result<()> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut f = options.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("{}: {e}", path.display()));
    }
    Ok(())
}

fn remove(path: &Path) {
    let _ = std::fs::remove_file(path);
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// The agent asks. Leftovers of an earlier request (an untaken secret, a decline, a taken mark) are removed.
pub fn ask(dir: &Path, pane: &str, label: &str) -> Result<(), String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("say what to paste (the label is empty)".into());
    }
    if label.chars().count() > MAX_LABEL {
        return Err(format!("the label is longer than {MAX_LABEL} characters"));
    }
    ensure_dir(dir)?;
    for kind in ["value", "declined", "taken"] {
        remove(&path_of(dir, pane, kind)?);
    }
    write_private(&path_of(dir, pane, "ask")?, label.as_bytes())
}

/// Withdraws the request (wait timed out, or gave up). A pasted secret still there is removed too.
pub fn cancel(dir: &Path, pane: &str) -> Result<(), String> {
    for kind in ["ask", "value"] {
        remove(&path_of(dir, pane, kind)?);
    }
    Ok(())
}

/// The person pasted into the box (from the page). Refused if not asked. Surrounding whitespace (the paste's newline) is trimmed.
pub fn put(dir: &Path, pane: &str, value: &str) -> Result<(), String> {
    let ask = path_of(dir, pane, "ask")?;
    if !ask.exists() {
        return Err("not-asked".into());
    }
    let value = value.trim();
    if value.is_empty() {
        return Err("empty".into());
    }
    if value.len() > MAX_VALUE {
        return Err("too-large".into());
    }
    write_private(&path_of(dir, pane, "value")?, value.as_bytes())?;
    remove(&ask);
    Ok(())
}

/// The person declined (from the page).
pub fn decline(dir: &Path, pane: &str) -> Result<(), String> {
    let ask = path_of(dir, pane, "ask")?;
    if !ask.exists() {
        return Err("not-asked".into());
    }
    write_private(&path_of(dir, pane, "declined")?, b"")?;
    remove(&ask);
    Ok(())
}

#[derive(Debug, PartialEq)]
pub enum Taken {
    Value(String),
    Declined,
    Nothing,
}

/// The agent takes it. The secret is removed after reading and the time is kept (the page's "received").
pub fn take(dir: &Path, pane: &str) -> Result<Taken, String> {
    let value = path_of(dir, pane, "value")?;
    match std::fs::read(&value) {
        Ok(bytes) => {
            remove(&value);
            let text = String::from_utf8(bytes).map_err(|_| "the pasted value is not UTF-8".to_string())?;
            let _ = write_private(&path_of(dir, pane, "taken")?, now_secs().to_string().as_bytes());
            return Ok(Taken::Value(text));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{}: {e}", value.display())),
    }
    let declined = path_of(dir, pane, "declined")?;
    if declined.exists() {
        remove(&declined);
        return Ok(Taken::Declined);
    }
    Ok(Taken::Nothing)
}

/// The shape handed to the page (never contains the secret).
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HandoffState {
    /// The label while asked.
    pub asking: Option<String>,
    /// Pasted and not yet taken.
    pub pasted: bool,
    /// When it was taken (UNIX seconds).
    pub taken_at: Option<u64>,
}

pub fn state(dir: &Path, pane: &str) -> HandoffState {
    let read = |kind: &str| path_of(dir, pane, kind).ok().and_then(|p| std::fs::read_to_string(p).ok());
    HandoffState {
        asking: read("ask").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        pasted: path_of(dir, pane, "value").map(|p| p.exists()).unwrap_or(false),
        taken_at: read("taken").and_then(|s| s.trim().parse().ok()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join(HANDOFF_DIR);
        (t, d)
    }

    #[test]
    fn ask_put_take_hands_the_value_over_once() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "Cloudflare API token").unwrap();
        assert_eq!(state(&d, "shell-1").asking.as_deref(), Some("Cloudflare API token"));
        put(&d, "shell-1", "  secret-123\n").unwrap();
        let s = state(&d, "shell-1");
        assert_eq!((s.asking, s.pasted), (None, true), "the box goes away once pasted");
        assert_eq!(take(&d, "shell-1").unwrap(), Taken::Value("secret-123".into()));
        assert_eq!(take(&d, "shell-1").unwrap(), Taken::Nothing, "taken once, then gone");
        let s = state(&d, "shell-1");
        assert!(!s.pasted && s.taken_at.is_some());
        assert!(!d.join("shell-1.value").exists());
    }

    /// An unasked pane cannot be pasted into (a secret with no box would be left that nobody takes).
    #[test]
    fn nothing_can_be_put_where_nobody_asked() {
        let (_t, d) = dir();
        assert_eq!(put(&d, "shell-1", "x").unwrap_err(), "not-asked");
        ask(&d, "shell-2", "token").unwrap();
        assert_eq!(put(&d, "shell-1", "x").unwrap_err(), "not-asked", "another pane's ask does not count");
    }

    #[test]
    fn declining_is_read_once_and_ends_the_ask() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "token").unwrap();
        decline(&d, "shell-1").unwrap();
        assert_eq!(state(&d, "shell-1").asking, None);
        assert_eq!(take(&d, "shell-1").unwrap(), Taken::Declined);
        assert_eq!(take(&d, "shell-1").unwrap(), Taken::Nothing);
    }

    /// A new request does not carry over the earlier one's leftovers (untaken secret, taken mark).
    #[test]
    fn a_new_ask_clears_what_the_last_one_left() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "old").unwrap();
        put(&d, "shell-1", "stale").unwrap();
        ask(&d, "shell-1", "new").unwrap();
        assert_eq!(take(&d, "shell-1").unwrap(), Taken::Nothing, "the stale value is gone");
        assert_eq!(state(&d, "shell-1").asking.as_deref(), Some("new"));
    }

    #[test]
    fn cancel_removes_the_ask_and_any_value() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "token").unwrap();
        cancel(&d, "shell-1").unwrap();
        assert_eq!(state(&d, "shell-1"), HandoffState::default());
    }

    #[test]
    fn empty_and_oversized_values_are_refused() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "token").unwrap();
        assert_eq!(put(&d, "shell-1", " \n ").unwrap_err(), "empty");
        assert_eq!(put(&d, "shell-1", &"x".repeat(MAX_VALUE + 1)).unwrap_err(), "too-large");
        assert!(state(&d, "shell-1").asking.is_some(), "a refused paste keeps the box");
    }

    #[test]
    fn labels_must_say_something_and_stay_short() {
        let (_t, d) = dir();
        assert!(ask(&d, "shell-1", "  ").is_err());
        assert!(ask(&d, "shell-1", &"a".repeat(MAX_LABEL + 1)).is_err());
    }

    /// The pane marker becomes a file name, so spellings that leave the folder are refused.
    #[test]
    fn pane_ids_cannot_leave_the_folder() {
        let (_t, d) = dir();
        for bad in ["", "../x", "a/b", ".hidden", "a b"] {
            assert!(ask(&d, bad, "token").is_err(), "{bad:?}");
        }
        assert!(valid_pane("shell-3@2"));
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_the_folder_and_the_value() {
        use std::os::unix::fs::PermissionsExt;
        let (_t, d) = dir();
        ask(&d, "shell-1", "token").unwrap();
        put(&d, "shell-1", "secret").unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&d), 0o700);
        assert_eq!(mode(&d.join("shell-1.value")), 0o600);
    }

    /// The shape handed to the page does not include the secret.
    #[test]
    fn the_state_never_carries_the_value() {
        let (_t, d) = dir();
        ask(&d, "shell-1", "token").unwrap();
        put(&d, "shell-1", "secret-xyz").unwrap();
        let json = serde_json::to_string(&state(&d, "shell-1")).unwrap();
        assert!(!json.contains("secret-xyz"), "{json}");
    }
}
