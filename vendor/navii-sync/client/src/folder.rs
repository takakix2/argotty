//! The folder being kept in step: Markdown files outside hidden directories. Symlinks are not followed.

use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

/// Relative path (with `/`) → (modified, size). Names are the ones the directory lists, so a file that
/// differs only in case is not mistaken for another on macOS and Windows.
pub type Scan = BTreeMap<String, (SystemTime, u64)>;

pub fn scan(root: &Path) -> Result<Scan, String> {
    fn walk(dir: &Path, prefix: &str, out: &mut Scan) -> std::io::Result<()> {
        for item in std::fs::read_dir(dir)? {
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let kind = item.file_type()?;
            if kind.is_dir() {
                walk(&item.path(), &format!("{prefix}{name}/"), out)?;
            } else if kind.is_file() && is_markdown(&name) && !ignored(&name) {
                let meta = item.metadata()?;
                out.insert(format!("{prefix}{name}"), (meta.modified()?, meta.len()));
            }
        }
        Ok(())
    }
    // An unreadable directory fails the scan: a partial one would read as deletions.
    let mut out = Scan::new();
    walk(root, "", &mut out).map_err(|e| format!("cannot read {}: {e}", root.display()))?;
    Ok(out)
}

/// `MEMORY*.md`: the index each machine builds for itself. Sharing it makes one file that every note
/// edit changes, and two machines then collide on it. Never sent, received or deleted.
pub fn ignored(rel: &str) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    name.starts_with("MEMORY") && name.ends_with(".md")
}

fn is_markdown(name: &str) -> bool {
    name.rsplit_once('.')
        .is_some_and(|(_, ext)| ext.eq_ignore_ascii_case("md"))
}

/// A path received from the server, placed under `root` only if a scan could have produced it.
pub fn place(root: &Path, rel: &str) -> Option<PathBuf> {
    let plain = Path::new(rel)
        .components()
        .all(|c| matches!(c, Component::Normal(_)));
    let visible = rel
        .split('/')
        .all(|part| !part.is_empty() && !part.starts_with('.'));
    if !plain || !visible || rel.contains('\\') || !is_markdown(rel) {
        return None;
    }
    // No symlinked directory on the way: it could lead out of the folder.
    let mut at = root.to_path_buf();
    for part in rel.split('/') {
        at.push(part);
        if std::fs::symlink_metadata(&at).is_ok_and(|m| m.is_symlink()) {
            return None;
        }
    }
    Some(at)
}

pub fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path.parent().ok_or("no parent")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".sync-{}.tmp", crate::config::random_hex(6)));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_index_files_are_left_alone() {
        assert!(ignored("MEMORY.md") && ignored("MEMORY.misc-2.md") && ignored("sub/MEMORY.md"));
        assert!(!ignored("memory-notes.md") && !ignored("MEMORY/a.md") && !ignored("a-MEMORY.md"));
    }

    #[test]
    fn a_received_name_cannot_leave_the_folder() {
        let root = std::env::temp_dir().join(format!("tms-place-{}", crate::config::random_hex(6)));
        std::fs::create_dir_all(&root).unwrap();
        assert!(place(&root, "notes/a.md").is_some());
        for bad in [
            "../a.md",
            "a/../../b.md",
            "/etc/a.md",
            ".claude/a.md",
            "a//b.md",
            "a\\b.md",
            "run.sh",
            "",
        ] {
            assert!(place(&root, bad).is_none(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(std::env::temp_dir(), root.join("out")).unwrap();
            assert!(place(&root, "out/a.md").is_none());
        }
        std::fs::remove_dir_all(&root).unwrap();
    }
}
