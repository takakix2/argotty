//! Terminal background pictures: `~/.argo/space/argotty/backgrounds/<file>`. The folder is inside the space, so
//! pictures reach the person's other computers when the space carries images. Which one is shown is
//! `backgroundImage` in the config (a file name; empty is none), and profiles carry it.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use std::fs;
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 20 * 1024 * 1024;
const TYPES: [(&str, &str); 5] =
    [("jpg", "image/jpeg"), ("jpeg", "image/jpeg"), ("png", "image/png"), ("gif", "image/gif"), ("webp", "image/webp")];

pub(crate) fn backgrounds_dir(argo_dir: &Path) -> PathBuf {
    argo_dir.join(crate::space_fs::SPACE_DIR).join("argotty").join("backgrounds")
}

fn dir() -> Option<PathBuf> {
    crate::config::argo_config_dir().map(|d| backgrounds_dir(&d))
}

fn mime_of(name: &str) -> Option<&'static str> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    TYPES.iter().find(|(e, _)| *e == ext).map(|(_, m)| *m)
}

/// A plain picture file name: nothing that leaves the folder, no hidden file.
fn name_ok(name: &str) -> bool {
    !name.starts_with('.') && !name.contains(['/', '\\']) && !name.chars().any(char::is_control) && mime_of(name).is_some()
}

fn read_data_url(dir: &Path, name: &str) -> Option<String> {
    if !name_ok(name) {
        return None;
    }
    let path = dir.join(name);
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    Some(format!("data:{};base64,{}", mime_of(name)?, STANDARD.encode(fs::read(&path).ok()?)))
}

/// Sample pictures (`docs/BACKGROUNDS.md`).
const SAMPLES: [(&str, &[u8]); 3] = [
    ("deep-field.jpg", include_bytes!("../backgrounds/deep-field.jpg")),
    ("sakura-canopy.jpg", include_bytes!("../backgrounds/sakura-canopy.jpg")),
    ("snow-branches.jpg", include_bytes!("../backgrounds/snow-branches.jpg")),
];

pub(crate) fn add_samples(argo_dir: &Path) -> std::io::Result<()> {
    add_samples_once(&argo_dir.join("background-samples-added"), &backgrounds_dir(argo_dir), &SAMPLES)
}

/// Once per computer: put the samples in the folder, unless there is a folder already (the person's own, or one the
/// space brought). The mark is outside the space, so a sample that was removed does not come back here.
pub(crate) fn add_samples_once(mark: &Path, dir: &Path, samples: &[(&str, &[u8])]) -> std::io::Result<()> {
    if mark.exists() {
        return Ok(());
    }
    if !dir.exists() {
        fs::create_dir_all(dir)?;
        for (name, bytes) in samples {
            crate::atomic_io::write_atomic(&dir.join(name), bytes)?;
        }
    }
    fs::write(mark, "")
}

#[tauri::command]
pub fn get_background_image(name: String) -> Option<String> {
    read_data_url(&dir()?, &name)
}

/// The pictures in the folder, by name.
#[tauri::command]
pub fn list_background_images() -> Vec<String> {
    let Some(entries) = dir().and_then(|d| fs::read_dir(d).ok()) else {
        return Vec::new();
    };
    let mut out: Vec<String> =
        entries.flatten().filter_map(|e| e.file_name().to_str().filter(|n| name_ok(n)).map(str::to_owned)).collect();
    out.sort();
    out
}

/// Changes when a picture in the folder does.
#[tauri::command]
pub fn background_images_stamp() -> String {
    dir().map(|d| crate::user_themes::themes_stamp(&d)).unwrap_or_default()
}

/// The picture in the folder with exactly these bytes, whatever its name.
fn same_picture(dir: &Path, bytes: &[u8]) -> Option<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| fs::metadata(e.path()).is_ok_and(|m| m.is_file() && m.len() == bytes.len() as u64))
        .filter_map(|e| e.file_name().into_string().ok().filter(|n| name_ok(n)))
        .collect();
    names.sort();
    names.into_iter().find(|n| fs::read(dir.join(n)).is_ok_and(|have| have == bytes))
}

/// Writes the picture in `data_url` under a name made from `original`, and returns that name. A picture that is
/// already in the folder is reused under the name it has; a different picture never replaces one that is there.
fn save_into(dir: &Path, data_url: &str, original: &str) -> Result<String, String> {
    let (head, body) = data_url.split_once(";base64,").ok_or("not a base64 data URL")?;
    let mime = head.strip_prefix("data:").ok_or("not a data URL")?;
    let ext = TYPES.iter().find(|(_, m)| *m == mime).map(|(e, _)| *e).ok_or("unsupported picture type")?;
    let bytes = STANDARD.decode(body).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("the picture is too large".into());
    }
    let stem = Path::new(original).file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    let stem: String = stem.chars().filter(|c| !c.is_control() && !matches!(c, '/' | '\\' | ':')).take(64).collect();
    let stem = stem.trim().trim_start_matches('.');
    let name = format!("{}.{ext}", if stem.is_empty() { "background" } else { stem });
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    if let Some(have) = same_picture(dir, &bytes) {
        return Ok(have);
    }
    let name = crate::space_fs::unique_rel(dir, &name, false);
    crate::atomic_io::write_atomic(&dir.join(&name), &bytes).map_err(|e| e.to_string())?;
    Ok(name)
}

#[tauri::command]
pub fn save_background_image(data_url: String, file_name: String) -> Result<String, String> {
    save_into(&dir().ok_or("no config dir")?, &data_url, &file_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_are_added_once_and_stay_removed() {
        let argo = std::env::temp_dir().join(format!("argotty-samples-{}", std::process::id()));
        let _ = fs::remove_dir_all(&argo);
        fs::create_dir_all(&argo).unwrap();
        add_samples(&argo).unwrap();
        let dir = backgrounds_dir(&argo);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), SAMPLES.len());
        fs::remove_dir_all(&dir).unwrap();
        add_samples(&argo).unwrap();
        assert!(!dir.exists());
        fs::remove_file(argo.join("background-samples-added")).unwrap();
        fs::create_dir_all(&dir).unwrap();
        add_samples(&argo).unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 0, "a folder that is there is left alone");
        fs::remove_dir_all(&argo).unwrap();
    }

    #[test]
    fn an_added_picture_keeps_its_name_and_never_replaces_another() {
        let dir = std::env::temp_dir().join(format!("argotty-added-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let url = |b: &[u8]| format!("data:image/jpeg;base64,{}", STANDARD.encode(b));
        assert_eq!(save_into(&dir, &url(b"one"), "onsen.png").unwrap(), "onsen.jpg");
        assert_eq!(save_into(&dir, &url(b"one"), "onsen.jpg").unwrap(), "onsen.jpg");
        assert_eq!(save_into(&dir, &url(b"one"), "onsenFv6ovQ.jpg").unwrap(), "onsen.jpg", "the same picture, another name");
        assert_eq!(save_into(&dir, &url(b"two"), "onsen.jpg").unwrap(), "onsen (2).jpg");
        assert_eq!(save_into(&dir, &url(b"two"), "onsen.jpg").unwrap(), "onsen (2).jpg");
        assert_eq!(save_into(&dir, &url(b"x"), "../.hidden").unwrap(), "hidden.jpg");
        assert!(save_into(&dir, "data:text/html;base64,eA==", "a").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_a_picture_in_the_folder_is_read() {
        let dir = std::env::temp_dir().join(format!("argotty-backgrounds-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        fs::write(dir.join("onsen.JPG"), b"one").unwrap();
        fs::write(dir.join("sub/in.jpg"), b"x").unwrap();
        fs::write(dir.join("note.txt"), b"x").unwrap();
        fs::write(dir.join(".h.jpg"), b"x").unwrap();
        assert_eq!(read_data_url(&dir, "onsen.JPG").unwrap(), format!("data:image/jpeg;base64,{}", STANDARD.encode(b"one")));
        for name in ["sub/in.jpg", "../onsen.JPG", "note.txt", ".h.jpg", "gone.png"] {
            assert!(read_data_url(&dir, name).is_none(), "{name}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }
}
