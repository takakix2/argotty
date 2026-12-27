//! Screen-effect and live-background presets as data: `~/.argo/space/argotty/effects/<name>.toml`, one preset per
//! file. The folder is inside the space, so a preset reaches every computer the way a colour scheme does.
//! Only values are read here; what they may be is decided in one place, `src/effectRules.ts` / `src/backdropRules.ts`.
//! No code and no CSS: that is what makes a file safe to receive from another computer.

use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 16 * 1024;
const MAX_FILES: usize = 100;
const EXT: &str = ".toml";

pub(crate) fn effects_dir(argo_dir: &Path) -> PathBuf {
    argo_dir.join(crate::space_fs::SPACE_DIR).join("argotty").join("effects")
}

/// Sample presets, the files in `docs/effects/`. The scenes among them name pictures of `background_images.rs`.
const SAMPLES: [(&str, &[u8]); 5] = [
    ("blossom-canopy.toml", include_bytes!("../../docs/effects/blossom-canopy.toml")),
    ("crt.toml", include_bytes!("../../docs/effects/crt.toml")),
    ("rain.toml", include_bytes!("../../docs/effects/rain.toml")),
    ("snow.toml", include_bytes!("../../docs/effects/snow.toml")),
    ("snowy-woods.toml", include_bytes!("../../docs/effects/snowy-woods.toml")),
];

/// Puts the samples in the folder once per computer, the way the sample pictures are.
pub(crate) fn add_samples(argo_dir: &Path) -> std::io::Result<()> {
    crate::background_images::add_samples_once(&argo_dir.join("effect-samples-added"), &effects_dir(argo_dir), &SAMPLES)
}

#[derive(Debug, Serialize, PartialEq)]
pub struct EffectFile {
    /// The file name without `.toml`.
    pub name: String,
    /// The file's table, as is.
    pub data: serde_json::Value,
}

/// The presets in `dir`, by name; empty when there is no folder. A file that cannot be read is skipped with a line in the log.
pub(crate) fn read_effects(dir: &Path) -> Vec<EffectFile> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<EffectFile> = entries
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().to_str()?.to_string();
            let name = file.strip_suffix(EXT).filter(|n| !n.is_empty() && !n.starts_with('.'))?.to_string();
            let meta = fs::metadata(e.path()).ok()?; // follows symlinks, as colour schemes do
            if !meta.is_file() || meta.len() > MAX_BYTES {
                return None;
            }
            let text = fs::read_to_string(e.path()).ok()?;
            match text.parse::<toml::Table>().map_err(|e| e.to_string()).and_then(|t| serde_json::to_value(t).map_err(|e| e.to_string())) {
                Ok(data) => Some(EffectFile { name, data }),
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

#[tauri::command]
pub fn list_effect_files() -> Vec<EffectFile> {
    crate::config::argo_config_dir().map(|d| read_effects(&effects_dir(&d))).unwrap_or_default()
}

/// Changes when a file in the folder does (`src/themeWatch.ts` compares it once a second).
#[tauri::command]
pub fn effect_files_stamp() -> String {
    crate::config::argo_config_dir().map(|d| crate::user_themes::themes_stamp(&effects_dir(&d))).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_sample_is_added_and_can_be_read() {
        let argo = std::env::temp_dir().join(format!("argotty-effect-samples-{}", std::process::id()));
        let _ = fs::remove_dir_all(&argo);
        fs::create_dir_all(&argo).unwrap();
        add_samples(&argo).unwrap();
        let dir = effects_dir(&argo);
        assert_eq!(read_effects(&dir).len(), SAMPLES.len());
        let shipped = fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/effects")).unwrap().count();
        assert_eq!(shipped, SAMPLES.len(), "a file in docs/effects/ is missing from SAMPLES");
        fs::remove_file(dir.join("rain.toml")).unwrap();
        add_samples(&argo).unwrap();
        assert!(!dir.join("rain.toml").exists(), "a removed sample stays removed");
        fs::remove_dir_all(&argo).unwrap();
    }

    #[test]
    fn reads_values_and_skips_what_is_not_a_preset_file() {
        let dir = std::env::temp_dir().join(format!("argotty-effects-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        assert!(read_effects(&dir).is_empty());
        fs::create_dir_all(dir.join("folder.toml")).unwrap();
        fs::write(dir.join("crt.toml"), "type = \"effect\"\nscanline = 0.25\n").unwrap();
        fs::write(dir.join("broken.toml"), "scanline = ").unwrap();
        fs::write(dir.join("notes.md"), "x = 1\n").unwrap();
        fs::write(dir.join(".hidden.toml"), "x = 1\n").unwrap();
        fs::write(dir.join("big.toml"), format!("# {}\n", "a".repeat(MAX_BYTES as usize))).unwrap();
        let got = read_effects(&dir);
        assert_eq!(got, vec![EffectFile { name: "crt".into(), data: serde_json::json!({ "type": "effect", "scanline": 0.25 }) }]);
        fs::remove_dir_all(&dir).unwrap();
    }
}
