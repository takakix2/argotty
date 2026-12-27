//! Profiles: named sets of appearance settings (`$ARGOTTY_SPACE/argotty/profiles/<name>.toml`).
//!
//! They live in the space, so sync carries them to every computer, and each computer picks its own.
//! Files in the older `~/.argo/profiles/` are moved on first use ([`migrate_in`]); changes arriving from
//! sync are applied by [`profiles_reconcile`].
//!
//! The selected profile is live:
//! - reading lays its fields over `config.toml` ([`lay_active_over`]);
//! - saving writes `config.toml` and mirrors the appearance fields into the profile ([`mirror`]);
//! - switching lays the new profile over, saves, and tells the other windows ([`switch_profile`]).
//!
//! So `config.toml` always holds the values in effect, even if a profile file disappears. Only the
//! `[appearance]` section is touched; other sections are kept.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::{AppConfig, ConfigOrchestrator};

const MAX_PROFILES: usize = 200;
const MAX_NAME_CHARS: usize = 64;

/// One list of the `[appearance]` fields, from which the struct, the copy from a config and the
/// overlay onto a config are all generated.
macro_rules! appearance {
    ($($field:ident: $ty:ty),* $(,)?) => {
        /// The appearance fields. A missing field (`None`) keeps the `config.toml` value.
        #[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct Appearance {
            $(#[serde(default, skip_serializing_if = "Option::is_none")] pub $field: Option<$ty>,)*
        }

        impl Appearance {
            /// Copies the whole appearance of the current config.
            pub fn of(config: &AppConfig) -> Self {
                Self { $($field: Some(config.$field.clone()),)* }
            }

            /// Lays only the fields that are set over `config`.
            pub fn lay_over(&self, config: &mut AppConfig) {
                $(if let Some(v) = &self.$field { config.$field = v.clone(); })*
            }
        }
    };
}

appearance! {
    font_size: u32,
    font_family: String,
    line_height: f64,
    ui_font_family: String,
    ui_font_size: u32,
    theme: String,
    ui_theme: String,
    background_color: String,
    background_image: String,
    background_dim: f64,
    background_blur: f64,
    cursor_style: String,
    cursor_blink: bool,
    progress_style: String,
    progress_color: String,
    board_font_size: u32,
    effect_enabled: bool,
    effect: String,
    backdrop_enabled: bool,
    backdrop: String,
}

/// A failure reported to the page, which translates the message (`src/profilePage.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProfileError {
    /// The name cannot be a file name.
    InvalidName,
    /// Another profile already has that name.
    Exists,
    /// No profile of that name.
    NotFound,
    /// The file exists but cannot be parsed.
    Unreadable,
    /// Could not write or delete.
    Io,
}

/// The profile folder (inside the space) under `argo_dir` (`~/.argo`).
pub(crate) fn profiles_dir_in(argo_dir: &Path) -> PathBuf {
    argo_dir.join(crate::space_fs::SPACE_DIR).join("argotty").join("profiles")
}

/// The profile folder. The first call in this process moves profiles from the old location.
pub(crate) fn profiles_dir() -> Option<PathBuf> {
    static MIGRATED: std::sync::Once = std::sync::Once::new();
    let argo = crate::config::argo_config_dir()?;
    MIGRATED.call_once(|| match migrate_in(&argo) {
        Ok(0) => {}
        Ok(n) => eprintln!("[argotty] moved {n} profile(s) into ~/.argo/space/argotty/profiles/"),
        Err(e) => eprintln!("[argotty] could not move the profiles into the space: {e}"),
    });
    Some(profiles_dir_in(&argo))
}

/// Moves `~/.argo/profiles/<name>.toml` into the space and returns how many were moved. A name that is
/// already there (case ignored) is not overwritten; that file stays where it was.
pub(crate) fn migrate_in(argo_dir: &Path) -> std::io::Result<usize> {
    let old = argo_dir.join("profiles");
    let names = list_in(&old);
    if names.is_empty() {
        return Ok(0);
    }
    let dir = profiles_dir_in(argo_dir);
    fs::create_dir_all(&dir)?;
    let mut moved = 0;
    for name in names {
        if existing_spelling(&dir, &name).is_some() {
            eprintln!("[argotty] ~/.argo/profiles/{name}.toml: already in the space, kept both");
            continue;
        }
        fs::rename(file_of(&old, &name), file_of(&dir, &name))?;
        moved += 1;
    }
    let _ = fs::remove_dir(&old); // removed only if now empty
    Ok(moved)
}

/// The config after the selected profile's file changed (space sync or a hand edit), or `None` if
/// nothing changes.
/// - Different content: laid over again (right after our own save the values are equal, so `None` and
///   no ping-pong).
/// - Missing: back to no profile (the look stays, as in `delete_profile`). If only the case of the
///   spelling differs, switch to that spelling.
/// - Unreadable (e.g. half written): left alone.
pub(crate) fn reconcile_in(dir: &Path, config: &AppConfig) -> Option<AppConfig> {
    if config.profile.is_empty() {
        return None;
    }
    let name = existing_spelling(dir, &config.profile);
    let Some(name) = name else {
        let mut next = config.clone();
        next.profile.clear();
        return Some(next);
    };
    let appearance = read_in(dir, &name).ok()?;
    let mut next = config.clone();
    next.profile = name;
    appearance.lay_over(&mut next);
    let same = serde_json::to_value(&next).ok()? == serde_json::to_value(config).ok()?;
    (!same).then_some(next)
}

/// Whether the name can be a file name. The answer is the same on every OS, since profiles travel
/// between computers.
pub(crate) fn valid_name(name: &str) -> bool {
    const FORBIDDEN: [char; 9] = ['/', '\\', ':', '*', '?', '"', '<', '>', '|'];
    const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];
    let lower = name.to_lowercase();
    let device = RESERVED.contains(&lower.as_str())
        || (lower.len() == 4
            && (lower.starts_with("com") || lower.starts_with("lpt"))
            && lower.ends_with(|c: char| c.is_ascii_digit() && c != '0'));
    !name.is_empty()
        && name.chars().count() <= MAX_NAME_CHARS
        && name == name.trim()
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name.chars().any(|c| c.is_control() || FORBIDDEN.contains(&c))
        && !device
}

/// Names of the profiles in `dir`, sorted; empty if `dir` is missing.
pub(crate) fn list_in(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if path.extension()? != "toml" || !e.metadata().ok()?.is_file() {
                return None;
            }
            let name = path.file_stem()?.to_str()?.to_string();
            valid_name(&name).then_some(name)
        })
        .collect();
    names.sort();
    names.truncate(MAX_PROFILES);
    names
}

/// The existing spelling of a profile. Names differing only in case are the same profile, because they
/// are one file on macOS and Windows but two on Linux.
pub(crate) fn existing_spelling(dir: &Path, name: &str) -> Option<String> {
    let wanted = name.to_lowercase();
    list_in(dir).into_iter().find(|n| n.to_lowercase() == wanted)
}

pub(crate) fn file_of(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.toml"))
}

/// Reads a profile's appearance. A file without `[appearance]` lays nothing over.
pub(crate) fn read_in(dir: &Path, name: &str) -> Result<Appearance, ProfileError> {
    if !valid_name(name) {
        return Err(ProfileError::InvalidName);
    }
    let text = fs::read_to_string(file_of(dir, name)).map_err(|_| ProfileError::NotFound)?;
    let table: toml::Table = toml::from_str(&text).map_err(|_| ProfileError::Unreadable)?;
    let mut appearance: Appearance = match table.get("appearance") {
        Some(section) => section.clone().try_into().map_err(|_| ProfileError::Unreadable)?,
        None => Appearance::default(),
    };
    // A profile written before the live background switch: if it names a background, the switch follows
    // it (as in `config::fill_backdrop_switch`), so selecting it does not lose the background.
    if appearance.backdrop_enabled.is_none() {
        appearance.backdrop_enabled = appearance.backdrop.as_ref().map(|b| !b.is_empty());
    }
    Ok(appearance)
}

/// Replaces the profile's `[appearance]`, keeping other sections. Does not write if nothing changes.
pub(crate) fn write_in(dir: &Path, name: &str, appearance: &Appearance) -> Result<(), ProfileError> {
    if !valid_name(name) {
        return Err(ProfileError::InvalidName);
    }
    let path = file_of(dir, name);
    let before = fs::read_to_string(&path).ok();
    // An existing file that cannot be parsed is not rewritten: its sections could not be kept.
    let mut table: toml::Table = match &before {
        Some(text) => toml::from_str(text).map_err(|_| ProfileError::Unreadable)?,
        None => toml::Table::new(),
    };
    let section = toml::Value::try_from(appearance).map_err(|_| ProfileError::Io)?;
    table.insert("appearance".to_string(), section);
    let text = toml::to_string_pretty(&table).map_err(|_| ProfileError::Io)?;
    if before.as_deref() == Some(text.as_str()) {
        return Ok(());
    }
    fs::create_dir_all(dir).map_err(|_| ProfileError::Io)?;
    crate::atomic_io::write_atomic(&path, text.as_bytes()).map_err(|_| ProfileError::Io)
}

/// Renames a profile's file; its content (unknown sections included) is untouched. Never overwrites another
/// profile. Changing only the case is allowed.
pub(crate) fn rename_in(dir: &Path, from: &str, to: &str) -> Result<(), ProfileError> {
    if !valid_name(from) || !valid_name(to) {
        return Err(ProfileError::InvalidName);
    }
    let source = file_of(dir, from);
    if !source.is_file() {
        return Err(ProfileError::NotFound);
    }
    if from == to {
        return Ok(());
    }
    let taken = existing_spelling(dir, to).is_some() && from.to_lowercase() != to.to_lowercase();
    // On Linux two files may already differ only in case.
    let two_files = list_in(dir).iter().any(|n| n == to);
    if taken || two_files {
        return Err(ProfileError::Exists);
    }
    fs::rename(source, file_of(dir, to)).map_err(|_| ProfileError::Io)
}

/// At startup: lays the selected profile over `config`. If it cannot be read, falls back to no profile;
/// `config.toml` holds the values in effect, so the look does not change.
pub(crate) fn lay_active_over_in(dir: &Path, config: &mut AppConfig) {
    if config.profile.is_empty() {
        return;
    }
    match read_in(dir, &config.profile) {
        Ok(appearance) => appearance.lay_over(config),
        Err(e) => {
            eprintln!("[argotty] profile {:?} could not be used ({e:?}), back to no profile", config.profile);
            config.profile.clear();
        }
    }
}

pub(crate) fn lay_active_over(config: &mut AppConfig) {
    if let Some(dir) = profiles_dir() {
        lay_active_over_in(&dir, config);
    }
}

/// On every save: mirrors the current appearance into the selected profile.
pub(crate) fn mirror(config: &AppConfig) {
    if config.profile.is_empty() {
        return;
    }
    let Some(dir) = profiles_dir() else { return };
    if let Err(e) = write_in(&dir, &config.profile, &Appearance::of(config)) {
        eprintln!("[argotty] profile {:?} could not be written ({e:?})", config.profile);
    }
}

// ────────────────────────────────────────────────────
// Tauri Commands
// ────────────────────────────────────────────────────

/// Saves, sends to the other windows, and returns the value to the calling window (which applies it).
pub(crate) fn adopt(
    window: &tauri::Window,
    app: &tauri::AppHandle,
    orchestrator: &ConfigOrchestrator,
    config: AppConfig,
) -> AppConfig {
    orchestrator.replace(config);
    let saved = orchestrator.get();
    crate::config::apply_webview_background(app, &saved.ui_theme);
    crate::config::emit_to_others(app, window.label(), "config-changed", saved.clone());
    saved
}

/// Stamp of the profile folder (names, sizes, modification times). The page compares it every second
/// (`themeWatch.ts`).
#[tauri::command]
pub fn profiles_stamp() -> String {
    profiles_dir().map(|d| crate::user_themes::themes_stamp(&d)).unwrap_or_default()
}

/// Re-applies the selected profile's file ([`reconcile_in`]) and sends changes to all windows. Returns
/// the current config.
#[tauri::command]
pub fn profiles_reconcile(
    window: tauri::Window,
    app: tauri::AppHandle,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> AppConfig {
    let config = orchestrator.get();
    match profiles_dir().and_then(|d| reconcile_in(&d, &config)) {
        Some(next) => adopt(&window, &app, &orchestrator, next),
        None => config,
    }
}

#[tauri::command]
pub fn list_profiles() -> Vec<String> {
    profiles_dir().map(|d| list_in(&d)).unwrap_or_default()
}

/// Selects a profile. An empty `name` means none (the look stays).
#[tauri::command]
pub fn switch_profile(
    window: tauri::Window,
    app: tauri::AppHandle,
    name: String,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> Result<AppConfig, ProfileError> {
    let mut config = orchestrator.get();
    if !name.is_empty() {
        let dir = profiles_dir().ok_or(ProfileError::Io)?;
        read_in(&dir, &name)?.lay_over(&mut config);
    }
    config.profile = name;
    Ok(adopt(&window, &app, &orchestrator, config))
}

/// Saves the current appearance under a name and selects it. An existing name (case ignored) is
/// overwritten.
#[tauri::command]
pub fn save_profile_as(
    window: tauri::Window,
    app: tauri::AppHandle,
    name: String,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> Result<AppConfig, ProfileError> {
    if !valid_name(&name) {
        return Err(ProfileError::InvalidName);
    }
    let dir = profiles_dir().ok_or(ProfileError::Io)?;
    let name = existing_spelling(&dir, &name).unwrap_or(name);
    let mut config = orchestrator.get();
    write_in(&dir, &name, &Appearance::of(&config))?;
    config.profile = name;
    Ok(adopt(&window, &app, &orchestrator, config))
}

/// Renames a profile ([`rename_in`]). If it was selected, it stays selected under the new name.
#[tauri::command]
pub fn rename_profile(
    window: tauri::Window,
    app: tauri::AppHandle,
    name: String,
    to: String,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> Result<AppConfig, ProfileError> {
    let dir = profiles_dir().ok_or(ProfileError::Io)?;
    rename_in(&dir, &name, &to)?;
    let mut config = orchestrator.get();
    if config.profile != name {
        return Ok(config);
    }
    config.profile = to;
    Ok(adopt(&window, &app, &orchestrator, config))
}

/// Deletes a profile. If it was selected, falls back to none (the look stays).
#[tauri::command]
pub fn delete_profile(
    window: tauri::Window,
    app: tauri::AppHandle,
    name: String,
    orchestrator: tauri::State<ConfigOrchestrator>,
) -> Result<AppConfig, ProfileError> {
    if !valid_name(&name) {
        return Err(ProfileError::InvalidName);
    }
    let dir = profiles_dir().ok_or(ProfileError::Io)?;
    let path = file_of(&dir, &name);
    if !path.is_file() {
        return Err(ProfileError::NotFound);
    }
    fs::remove_file(&path).map_err(|_| ProfileError::Io)?;
    let mut config = orchestrator.get();
    if config.profile != name {
        return Ok(config);
    }
    config.profile.clear();
    Ok(adopt(&window, &app, &orchestrator, config))
}

#[cfg(test)]
#[path = "profiles/tests.rs"]
mod tests;
