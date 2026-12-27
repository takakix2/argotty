//! File access to profiles for cloud sync.
//!
//! The page decides what to do (`src/syncMerge.ts`). This only reads files and hands them over, does
//! the writes and deletes decided, and keeps this device's record (`~/.argo/sync-state.toml`). HTTP
//! and login are not here (TS side, Firebase SDK).
//!
//! The record is per device and never synced (synced, "what was last in step" would become
//! another device's).
//!
//! Profiles live in the space and the space sync carries them. This path runs only once, to hand
//! over (fetching what exists only on the server, until `profilesInSpace` is set).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::{AppConfig, ConfigOrchestrator};
use crate::profiles::{self, ProfileError};

/// One local profile: its name and the file text as is (the server does not look inside).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProfileFile {
    pub name: String,
    pub body: String,
}

/// One record entry: the spelling, content hash and server rev when last in step.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SyncEntry {
    pub name: String,
    pub hash: String,
    pub rev: u64,
}

/// This device's record. If `uid` differs from the current account (signed in again) the page treats it as absent.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SyncState {
    #[serde(default)]
    pub uid: String,
    /// When the last sync completed (ms; "last synced" on screen).
    #[serde(default, rename = "lastSyncedAt")]
    pub last_synced_at: u64,
    /// `name_key` (lowercase) → entry.
    #[serde(default)]
    pub entries: BTreeMap<String, SyncEntry>,
    /// Profile sync has been handed over to the space (this path has synced once). Once set, this path does not run.
    /// Not cleared on sign-out (`forgetSyncState` in `cloudSync.ts`).
    #[serde(default, rename = "profilesInSpace")]
    pub profiles_in_space: bool,
}

fn state_path() -> Option<PathBuf> {
    crate::config::argo_config_dir().map(|d| d.join("sync-state.toml"))
}

pub(crate) fn read_state_at(path: &Path) -> SyncState {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| toml::from_str(&text).ok())
        .unwrap_or_default()
}

pub(crate) fn write_state_at(path: &Path, state: &SyncState) -> Result<(), ProfileError> {
    let text = toml::to_string_pretty(state).map_err(|_| ProfileError::Io)?;
    crate::atomic_io::write_atomic(path, text.as_bytes()).map_err(|_| ProfileError::Io)
}

/// All local profiles (in name order). Unreadable files are skipped (not uploaded, so other devices are not broken).
pub(crate) fn read_local_in(dir: &Path) -> Vec<ProfileFile> {
    profiles::list_in(dir)
        .into_iter()
        .filter_map(|name| {
            let body = fs::read_to_string(profiles::file_of(dir, &name)).ok()?;
            Some(ProfileFile { name, body })
        })
        .collect()
}

/// Writes what was downloaded and removes what was deleted. Everything is checked first (if anything
/// fails, nothing is touched): the name can be a file and the body parses as TOML.
/// A local spelling differing only in case is removed before writing (so Linux does not end up with two).
pub(crate) fn apply_in(dir: &Path, writes: &[ProfileFile], removes: &[String]) -> Result<(), ProfileError> {
    for w in writes {
        if !profiles::valid_name(&w.name) {
            return Err(ProfileError::InvalidName);
        }
        toml::from_str::<toml::Table>(&w.body).map_err(|_| ProfileError::Unreadable)?;
    }
    if removes.iter().any(|n| !profiles::valid_name(n)) {
        return Err(ProfileError::InvalidName);
    }
    if !writes.is_empty() {
        fs::create_dir_all(dir).map_err(|_| ProfileError::Io)?;
    }
    for w in writes {
        if let Some(old) = profiles::existing_spelling(dir, &w.name) {
            if old != w.name {
                fs::remove_file(profiles::file_of(dir, &old)).map_err(|_| ProfileError::Io)?;
            }
        }
        crate::atomic_io::write_atomic(&profiles::file_of(dir, &w.name), w.body.as_bytes())
            .map_err(|_| ProfileError::Io)?;
    }
    for name in removes {
        if let Some(existing) = profiles::existing_spelling(dir, name) {
            fs::remove_file(profiles::file_of(dir, &existing)).map_err(|_| ProfileError::Io)?;
        }
    }
    Ok(())
}

/// The new settings when a sync changed the selected profile, else `None`.
/// Deleted: back to Default (the look stays, as in `delete_profile`). Rewritten: laid over again.
pub(crate) fn config_after(dir: &Path, config: &AppConfig, writes: &[ProfileFile], removes: &[String]) -> Option<AppConfig> {
    if config.profile.is_empty() {
        return None;
    }
    let key = config.profile.to_lowercase();
    if let Some(w) = writes.iter().find(|w| w.name.to_lowercase() == key) {
        let mut next = config.clone();
        next.profile = w.name.clone();
        if let Ok(appearance) = profiles::read_in(dir, &w.name) {
            appearance.lay_over(&mut next);
        }
        return Some(next);
    }
    if removes.iter().any(|n| n.to_lowercase() == key) {
        let mut next = config.clone();
        next.profile.clear();
        return Some(next);
    }
    None
}

// ────────────────────────────────────────────────────
// Tauri Commands
// ────────────────────────────────────────────────────

#[tauri::command]
pub fn sync_read_profiles() -> Vec<ProfileFile> {
    profiles::profiles_dir().map(|d| read_local_in(&d)).unwrap_or_default()
}

/// Writes what was downloaded and removes what was deleted. If the selected profile changed, lays it over the
/// settings and sends them to all windows. Returns the current settings (the calling window applies them, as
/// `run` in `profilePage.ts` does).
#[tauri::command]
pub fn sync_apply(
    window: tauri::Window,
    app: tauri::AppHandle,
    writes: Vec<ProfileFile>,
    removes: Vec<String>,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> Result<AppConfig, ProfileError> {
    let dir = profiles::profiles_dir().ok_or(ProfileError::Io)?;
    apply_in(&dir, &writes, &removes)?;
    let config = orchestrator.get();
    Ok(match config_after(&dir, &config, &writes, &removes) {
        Some(next) => profiles::adopt(&window, &app, &orchestrator, next),
        None => config,
    })
}

#[tauri::command]
pub fn sync_read_state() -> SyncState {
    state_path().map(|p| read_state_at(&p)).unwrap_or_default()
}

#[tauri::command]
pub fn sync_write_state(state: SyncState) -> Result<(), ProfileError> {
    write_state_at(&state_path().ok_or(ProfileError::Io)?, &state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::Appearance;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("argotty-sync-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn file(name: &str, body: &str) -> ProfileFile {
        ProfileFile { name: name.into(), body: body.into() }
    }

    const NIGHT: &str = "[appearance]\nfontSize = 18\n";

    #[test]
    fn what_is_read_is_the_file_as_written_and_unreadable_names_are_left_out() {
        let d = dir("read");
        fs::write(d.join("Night.toml"), NIGHT).unwrap();
        fs::write(d.join("what?.toml"), NIGHT).unwrap_or(()); // cannot be created on Windows; not read even where it can
        fs::write(d.join("notes.txt"), "x").unwrap();
        assert_eq!(read_local_in(&d), vec![file("Night", NIGHT)]);
    }

    #[test]
    fn writes_and_removes_land() {
        let d = dir("apply");
        fs::write(d.join("Old.toml"), NIGHT).unwrap();
        apply_in(&d, &[file("Night", NIGHT)], &["old".into()]).unwrap();
        assert_eq!(read_local_in(&d), vec![file("Night", NIGHT)]);
    }

    #[test]
    fn a_new_spelling_replaces_the_old_one_instead_of_making_a_second_file() {
        let d = dir("spelling");
        fs::write(d.join("night.toml"), "[appearance]\n").unwrap();
        apply_in(&d, &[file("Night", NIGHT)], &[]).unwrap();
        assert_eq!(read_local_in(&d), vec![file("Night", NIGHT)]);
    }

    #[test]
    fn one_bad_item_touches_nothing() {
        let d = dir("atomic");
        fs::write(d.join("Keep.toml"), NIGHT).unwrap();
        assert_eq!(
            apply_in(&d, &[file("Night", NIGHT), file("Broken", "[appearance")], &["Keep".into()]),
            Err(ProfileError::Unreadable)
        );
        assert_eq!(apply_in(&d, &[file("a:b", NIGHT)], &[]), Err(ProfileError::InvalidName));
        assert_eq!(read_local_in(&d), vec![file("Keep", NIGHT)]);
    }

    #[test]
    fn the_active_profile_follows_what_came_down() {
        let d = dir("active");
        let mut config = AppConfig::default();
        config.profile = "night".into();
        config.font_size = 12;
        apply_in(&d, &[file("Night", NIGHT)], &[]).unwrap();
        let next = config_after(&d, &config, &[file("Night", NIGHT)], &[]).unwrap();
        assert_eq!((next.profile.as_str(), next.font_size), ("Night", 18));

        let gone = config_after(&d, &next, &[], &["NIGHT".into()]).unwrap();
        assert_eq!((gone.profile.as_str(), gone.font_size), ("", 18), "back to Default, the look stays");

        assert!(config_after(&d, &next, &[file("Other", NIGHT)], &["Else".into()]).is_none());
        assert!(config_after(&d, &AppConfig::default(), &[file("Night", NIGHT)], &[]).is_none());
    }

    #[test]
    fn the_record_round_trips_and_a_missing_or_broken_file_is_empty() {
        let d = dir("state");
        let path = d.join("sync-state.toml");
        assert_eq!(read_state_at(&path), SyncState::default());
        let mut state = SyncState { uid: "u1".into(), last_synced_at: 42, ..Default::default() };
        state.entries.insert("night".into(), SyncEntry { name: "Night".into(), hash: "abc".into(), rev: 3 });
        write_state_at(&path, &state).unwrap();
        assert_eq!(read_state_at(&path), state);
        fs::write(&path, "uid = [").unwrap();
        assert_eq!(read_state_at(&path), SyncState::default());
    }

    #[test]
    fn appearance_is_still_read_from_a_synced_file() {
        // The profile reader can read a downloaded file as is (profiles.rs decides the shape).
        let d = dir("readable");
        apply_in(&d, &[file("Night", NIGHT)], &[]).unwrap();
        let appearance: Appearance = profiles::read_in(&d, "Night").unwrap();
        assert_eq!(appearance.font_size, Some(18));
    }
}
