//! The space's log: what this computer did with the space, one Rheon v1 record a line, in
//! `~/.argo/logs/space-YYYY-MM-DD.jsonl` (local date), kept 90 days, not compressed (a few dozen lines a day).
//!
//! Outside the space, so it is not synced: each computer keeps its own side (one says `upload`, the other
//! `download`). `host` on every line lets logs from several computers be put together.
//! Never a token, a signed URL (its query is the key) or a note's body: the keys that could carry them are
//! dropped here, whoever calls.
//! Shared with the CLI (`board-cli`, `#[path]`): free of `tauri` and the config.

use serde_json::{Map, Value};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub const LOG_DIR: &str = "logs";
pub const KEEP_DAYS: i64 = 90;
const PREFIX: &str = "space-";
const SUFFIX: &str = ".jsonl";
/// Payload keys never written (they could carry a secret or a note's text).
const NEVER: [&str; 6] = ["token", "request", "url", "body", "authorization", "query"];

/// One record. The envelope (`v`, `source`, `type`, `event`, `ts`, `host`) wins over a payload key of the same name.
pub fn record(source: &str, event: &str, fields: Map<String, Value>, now: chrono::DateTime<chrono::Local>, host: &str) -> String {
    let mut m = Map::new();
    m.insert("v".into(), 1.into());
    m.insert("source".into(), source.into());
    m.insert("type".into(), "space".into());
    m.insert("event".into(), event.into());
    m.insert("ts".into(), now.to_rfc3339_opts(chrono::SecondsFormat::Micros, false).into());
    m.insert("host".into(), host.into());
    for (k, v) in fields {
        if !m.contains_key(&k) && !NEVER.contains(&k.to_ascii_lowercase().as_str()) {
            m.insert(k, v);
        }
    }
    Value::Object(m).to_string()
}

/// A name the log accepts for `event`: Rheon v1 §4 (lower-case kebab-case, `a-z0-9-`), short, so a page cannot
/// write an arbitrary key. The names in use are registered as `space:<event>` in rheon-protocol's registry.
pub fn valid_event(event: &str) -> bool {
    !event.is_empty()
        && event.len() <= 40
        && !event.starts_with('-')
        && !event.ends_with('-')
        && event.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn file_for(logs: &Path, day: chrono::NaiveDate) -> PathBuf {
    logs.join(format!("{PREFIX}{}{SUFFIX}", day.format("%Y-%m-%d")))
}

pub fn host() -> String {
    gethostname::gethostname().to_string_lossy().into_owned()
}

/// Append one record to today's file under `argo` (`~/.argo`). The first call in a process also drops files past
/// [`KEEP_DAYS`].
pub fn append(argo: &Path, source: &str, event: &str, fields: Map<String, Value>) -> io::Result<()> {
    if !valid_event(event) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not an event name"));
    }
    let logs = argo.join(LOG_DIR);
    fs::create_dir_all(&logs)?;
    let now = chrono::Local::now();
    static PRUNED: std::sync::Once = std::sync::Once::new();
    PRUNED.call_once(|| prune(&logs, now.date_naive()));
    let mut line = record(source, event, fields, now, &host());
    line.push('\n');
    // One write of one line with O_APPEND: lines from the app and the CLI do not interleave.
    fs::OpenOptions::new().create(true).append(true).open(file_for(&logs, now.date_naive()))?.write_all(line.as_bytes())
}

/// Remove `space-YYYY-MM-DD.jsonl` older than [`KEEP_DAYS`] before `today`. Anything else in the folder is left.
pub fn prune(logs: &Path, today: chrono::NaiveDate) {
    let Ok(items) = fs::read_dir(logs) else { return };
    for item in items.filter_map(Result::ok) {
        let name = item.file_name().to_string_lossy().into_owned();
        let Some(date) = name.strip_prefix(PREFIX).and_then(|n| n.strip_suffix(SUFFIX)) else { continue };
        let Ok(day) = chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d") else { continue };
        if (today - day).num_days() > KEEP_DAYS {
            let _ = fs::remove_file(item.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn fields(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn a_record_is_a_rheon_v1_line_with_host_and_a_microsecond_ts() {
        let now = chrono::Local.with_ymd_and_hms(2026, 12, 14, 1, 2, 3).unwrap();
        let line = record("argotty", "moved", fields(serde_json::json!({"to": "store", "paths": ["a.png"]})), now, "box");
        let v: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(v["v"], 1);
        assert_eq!(v["source"], "argotty");
        assert_eq!(v["type"], "space");
        assert_eq!(v["event"], "moved");
        assert_eq!(v["host"], "box");
        assert_eq!(v["to"], "store");
        let ts = v["ts"].as_str().unwrap();
        assert!(ts.starts_with("2026-12-14T01:02:03.000000"), "{ts}");
        assert!(chrono::DateTime::parse_from_rfc3339(ts).is_ok(), "an explicit offset: {ts}");
        assert!(!line.contains('\n'));
    }

    #[test]
    fn the_envelope_wins_and_secrets_never_get_in() {
        let now = chrono::Local::now();
        let f = fields(serde_json::json!({"type": "x", "v": 9, "token": "t", "Request": {"url": "u"}, "body": "note", "url": "u", "path": "a.md"}));
        let v: Value = serde_json::from_str(&record("argotty", "uploaded", f, now, "h")).unwrap();
        assert_eq!(v["type"], "space");
        assert_eq!(v["v"], 1);
        for k in ["token", "Request", "body", "url"] {
            assert!(v.get(k).is_none(), "{k} must not be written");
        }
        assert_eq!(v["path"], "a.md");
    }

    #[test]
    fn only_short_kebab_case_event_names() {
        assert!(valid_event("synced"));
        assert!(valid_event("remote-deleted"));
        assert!(!valid_event("sync_failed"), "kebab-case, not snake_case");
        assert!(!valid_event("clipboard.cut"));
        assert!(!valid_event("-x"));
        assert!(!valid_event(""));
        assert!(!valid_event("Move"));
        assert!(!valid_event("a b"));
        assert!(!valid_event(&"a".repeat(41)));
    }

    #[test]
    fn lines_go_to_todays_file_and_old_files_are_dropped() {
        let t = tempfile::tempdir().unwrap();
        append(t.path(), "argotty", "dir-created", fields(serde_json::json!({"path": "a"}))).unwrap();
        append(t.path(), "argotty-space", "put", Map::new()).unwrap();
        let today = file_for(&t.path().join(LOG_DIR), chrono::Local::now().date_naive());
        assert_eq!(fs::read_to_string(&today).unwrap().lines().count(), 2);

        let logs = t.path().join(LOG_DIR);
        let today = chrono::NaiveDate::from_ymd_opt(2026, 12, 14).unwrap();
        for (name, keep) in [
            ("space-2026-09-15.jsonl", true),  // 90 days
            ("space-2026-09-14.jsonl", false), // 91 days
            ("space-junk.jsonl", true),
            ("other-2020-01-01.jsonl", true),
        ] {
            fs::write(logs.join(name), "").unwrap();
            let _ = keep;
        }
        prune(&logs, today);
        assert!(logs.join("space-2026-09-15.jsonl").exists());
        assert!(!logs.join("space-2026-09-14.jsonl").exists());
        assert!(logs.join("space-junk.jsonl").exists());
        assert!(logs.join("other-2020-01-01.jsonl").exists());
    }
}
