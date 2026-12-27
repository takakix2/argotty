//! User color themes: one `<name>.toml` per theme in `~/.argo/space/argotty/themes/`.
//!
//! The folder is inside the space, so sync carries themes to every device; each device picks its own.
//!
//! ```toml
//! # ~/.argo/space/argotty/themes/Ocean.toml   <- listed as "Ocean"
//! background = "#0f1b2d"
//! foreground = "#cfe3ff"
//! cursor-color = "#5ec4ff"
//!
//! [palette]            # the 16 ANSI colors by name; only those written change
//! black = "#0f1b2d"
//! red = "#ff6b6b"
//! # …
//! bright-white = "#ffffff"
//! ```
//!
//! The keys are `COLOR_KEYS` and `PALETTE_NAMES`. A theme is converted here to Ghostty-style text, which
//! `src/userThemes.ts` interprets.
//!
//! `migrate` converts older layouts (`~/.argo/themes.toml`, and files in `~/.argo/themes/`) the first
//! time themes are read, keeping the originals.
//!
//! Only `.toml` files up to 64 KiB of UTF-8 are read: at most 200 themes, in name order.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 64 * 1024;
const MAX_FILES: usize = 200;
const EXT: &str = ".toml";

/// Where themes live (`~/.argo/space/argotty/themes`). `argo_dir` is `~/.argo`.
pub(crate) fn themes_dir(argo_dir: &Path) -> PathBuf {
    argo_dir.join(crate::space_fs::SPACE_DIR).join("argotty").join("themes")
}

#[derive(Debug, Serialize, PartialEq)]
pub struct UserTheme {
    pub name: String,
    pub text: String,
}

/// The keys that take a color (same names as Ghostty). The 16 colors come separately as `[palette]`.
const COLOR_KEYS: [&str; 6] =
    ["background", "foreground", "cursor-color", "cursor-text", "selection-background", "selection-foreground"];

/// Keys of `[palette]`, in ANSI order (0-15).
const PALETTE_NAMES: [&str; 16] = [
    "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
    "bright-black", "bright-red", "bright-green", "bright-yellow", "bright-blue", "bright-magenta", "bright-cyan", "bright-white",
];

/// One theme's TOML table to Ghostty-style text (what TS reads). `palette` is read only as a table of names, not as an array.
fn table_to_text(table: &toml::Table) -> String {
    let mut lines = Vec::new();
    for key in COLOR_KEYS {
        if let Some(s) = table.get(key).and_then(|v| v.as_str()) {
            lines.push(format!("{key} = {s}"));
        }
    }
    if let Some(palette) = table.get("palette").and_then(|v| v.as_table()) {
        for (i, name) in PALETTE_NAMES.iter().enumerate() {
            if let Some(s) = palette.get(*name).and_then(|v| v.as_str()) {
                lines.push(format!("palette = {i}={s}"));
            }
        }
    }
    lines.join("\n")
}

/// A theme written during migration: color keys and the 16 numbered slots.
struct Theme {
    colors: Vec<(&'static str, String)>,
    palette: [Option<String>; 16],
}

impl Theme {
    /// From a section of the old `themes.toml` (where `palette` was an array).
    fn from_old_section(section: &toml::Table) -> Self {
        let colors = COLOR_KEYS
            .iter()
            .filter_map(|k| section.get(*k).and_then(|v| v.as_str()).map(|v| (*k, v.to_string())))
            .collect();
        let mut palette: [Option<String>; 16] = Default::default();
        if let Some(arr) = section.get("palette").and_then(|v| v.as_array()) {
            for (i, c) in arr.iter().take(16).enumerate() {
                palette[i] = c.as_str().map(str::to_string);
            }
        }
        Theme { colors, palette }
    }

    /// From an old extensionless file (Ghostty-style text). Non-color keys are dropped.
    fn from_ghostty(text: &str) -> Self {
        let mut colors = Vec::new();
        let mut palette: [Option<String>; 16] = Default::default();
        for line in text.lines() {
            let s = line.trim();
            if s.is_empty() || s.starts_with('#') {
                continue;
            }
            let Some((key, value)) = s.split_once('=') else { continue };
            let (key, value) = (key.trim(), value.trim());
            if key == "palette" {
                if let Some((i, c)) = value.split_once('=') {
                    if let Ok(i) = i.trim().parse::<usize>() {
                        if i < 16 {
                            palette[i] = Some(c.trim().to_string());
                        }
                    }
                }
            } else if let Some(k) = COLOR_KEYS.iter().find(|k| **k == key) {
                colors.push((*k, value.to_string()));
            }
        }
        Theme { colors, palette }
    }

    /// TOML ordered for reading: color keys, then `[palette]` with 8 colors, a blank line, the 8 bright ones.
    fn to_toml(&self) -> String {
        let q = |v: &str| toml::Value::String(v.to_string()).to_string();
        let mut out = String::new();
        for key in COLOR_KEYS {
            if let Some((_, v)) = self.colors.iter().find(|(k, _)| *k == key) {
                out.push_str(&format!("{key} = {}\n", q(v)));
            }
        }
        if self.palette.iter().any(Option::is_some) {
            out.push_str("\n[palette]\n");
            for (i, name) in PALETTE_NAMES.iter().enumerate() {
                if i == 8 && self.palette[..8].iter().any(Option::is_some) && self.palette[8..].iter().any(Option::is_some) {
                    out.push('\n');
                }
                if let Some(v) = &self.palette[i] {
                    out.push_str(&format!("{name:<14} = {}\n", q(v)));
                }
            }
        }
        out
    }
}

/// One theme's TOML to Ghostty-style text. Unreadable TOML is an error (no guessing).
pub(crate) fn theme_toml_to_text(text: &str) -> Result<String, String> {
    let table: toml::Table = text.parse().map_err(|e: toml::de::Error| e.to_string())?;
    Ok(table_to_text(&table))
}

/// Whether a theme name can be a file name in the folder (no separators, leading `.`, control characters; not empty).
fn name_ok(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && !name.contains(['/', '\\']) && !name.chars().any(char::is_control)
}

/// Writes one theme as `<name>.toml`. An existing file is left alone (returns false).
fn write_theme(dir: &Path, name: &str, theme: &Theme) -> std::io::Result<bool> {
    let path = dir.join(format!("{name}{EXT}"));
    if path.exists() {
        return Ok(false);
    }
    crate::atomic_io::write_atomic(&path, theme.to_toml().as_bytes())?;
    Ok(true)
}

/// The first free path at `path` (appending `.1`, `.2`, … if taken).
fn free_path(path: PathBuf) -> PathBuf {
    if !path.exists() {
        return path;
    }
    (1..).map(|n| PathBuf::from(format!("{}.{n}", path.display()))).find(|p| !p.exists()).expect("a free name")
}

/// Moves old locations and formats into `<name>.toml` in `themes_dir`. Returns how many moved.
/// - An existing `.toml` of the same name is not overwritten (the source stays, or is set aside).
/// - An unreadable old `themes.toml` is neither moved nor renamed: fix it and it moves at the next start.
pub(crate) fn migrate(argo_dir: &Path) -> std::io::Result<usize> {
    let dir = themes_dir(argo_dir);
    let mut moved = 0;

    // 1: old `~/.argo/themes.toml` (one theme per section)
    let toml_path = argo_dir.join("themes.toml");
    match fs::read_to_string(&toml_path) {
        Ok(text) => {
            let all: toml::Table =
                text.parse().map_err(|e: toml::de::Error| std::io::Error::new(std::io::ErrorKind::InvalidData, e.to_string()))?;
            fs::create_dir_all(&dir)?;
            for (name, value) in &all {
                let Some(section) = value.as_table() else { continue };
                if !name_ok(name) {
                    eprintln!("[argotty] themes.toml [{name}]: not a usable file name, left in themes.toml.migrated");
                } else if write_theme(&dir, name, &Theme::from_old_section(section))? {
                    moved += 1;
                } else {
                    eprintln!("[argotty] themes.toml [{name}]: {name}{EXT} already exists, kept it");
                }
            }
            fs::rename(&toml_path, free_path(argo_dir.join("themes.toml.migrated")))?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }

    // 2: old `~/.argo/themes/`: move `<name>.toml`; convert extensionless (Ghostty-style) files and set them aside
    let old_dir = argo_dir.join("themes");
    let Ok(entries) = fs::read_dir(&old_dir) else { return Ok(moved) };
    let old: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            let meta = e.metadata().ok()?;
            (meta.is_file() && meta.len() <= MAX_BYTES).then(|| (name, e.path()))
        })
        .collect();
    for (file, path) in old {
        if let Some(name) = file.strip_suffix(EXT) {
            if !name_ok(name) {
                continue;
            }
            fs::create_dir_all(&dir)?;
            let dest = dir.join(&file);
            if dest.exists() {
                eprintln!("[argotty] ~/.argo/themes/{file}: already in the space, kept both");
                continue;
            }
            fs::rename(&path, &dest)?;
            moved += 1;
        } else if name_ok(&file) && !file.contains('.') {
            let Ok(text) = fs::read_to_string(&path) else { continue };
            fs::create_dir_all(&dir)?;
            if write_theme(&dir, &file, &Theme::from_ghostty(&text))? {
                moved += 1;
            } else {
                eprintln!("[argotty] ~/.argo/themes/{file}: {file}{EXT} already exists, kept it");
            }
            let aside = old_dir.join(".migrated");
            fs::create_dir_all(&aside)?;
            fs::rename(&path, free_path(aside.join(&file)))?;
        }
    }
    Ok(moved)
}

/// Collects `<name>.toml` in `dir` in name order as Ghostty-style text. Empty if `dir` is missing.
pub(crate) fn read_themes(dir: &Path) -> Vec<UserTheme> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<UserTheme> = entries
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_str()?.to_string();
            let name = file.strip_suffix(EXT)?.to_string();
            if !name_ok(&name) {
                return None;
            }
            let meta = e.metadata().ok()?; // follow symlinks (people link from dotfiles)
            if !meta.is_file() || meta.len() > MAX_BYTES {
                return None;
            }
            let text = fs::read_to_string(e.path()).ok()?;
            match theme_toml_to_text(&text) {
                Ok(text) => Some(UserTheme { name, text }),
                Err(err) => {
                    eprintln!("[argotty] {} could not be read, skipped: {err}", e.path().display());
                    None
                }
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out.truncate(MAX_FILES);
    out
}

/// `~/.argo/space/argotty/themes/*.toml` (empty if none). Old locations and formats are migrated first.
#[tauri::command]
pub fn list_user_themes() -> Vec<UserTheme> {
    let Some(dir) = crate::config::argo_config_dir() else {
        return Vec::new();
    };
    match migrate(&dir) {
        Ok(0) => {}
        Ok(n) => eprintln!("[argotty] moved {n} theme(s) into ~/.argo/space/argotty/themes/"),
        Err(e) => eprintln!("[argotty] old themes were not moved into ~/.argo/space/argotty/themes/: {e}"),
    }
    read_themes(&themes_dir(&dir))
}

/// A fingerprint of `dir` (names, sizes, mtimes). Only for noticing change, without reading contents:
/// the window compares it every second and reloads with `list_user_themes` (`src/themeWatch.ts`).
pub(crate) fn themes_stamp(dir: &Path) -> String {
    let Ok(entries) = fs::read_dir(dir) else {
        return String::new();
    };
    let mut lines: Vec<String> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
            Some(format!("{}\t{}\t{}", e.file_name().to_string_lossy(), meta.len(), mtime))
        })
        .collect();
    lines.sort();
    lines.join("\n")
}

/// The fingerprint of the themes folder (`themes_stamp`); also notices what the space sync brought from another device.
#[tauri::command]
pub fn user_themes_stamp() -> String {
    crate::config::argo_config_dir().map(|d| themes_stamp(&themes_dir(&d))).unwrap_or_default()
}

#[cfg(test)]
#[path = "user_themes/tests.rs"]
mod tests;
