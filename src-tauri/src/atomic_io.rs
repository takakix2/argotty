//! Two small I/O rules: replace a config file without tearing it ([`write_atomic`]) and
//! carry over UTF-8 split at a `write()` boundary ([`incomplete_utf8_tail`]).
//!
//! Copied from hsh's `atomic-carry` crate so that argotty builds without a sibling checkout.
//! Fixes made there do not arrive here: when changing a rule (invalid lead bytes are not held
//! back, writes go through symlinks, the mode is kept), check both.

use std::io::Write;

/// Atomically replaces one of the app's own state files (settings, manifests, caches).
///
/// `fs::write` truncates first, so a crash can leave an empty file, and an unreadable config falls back
/// to the defaults. This writes a temporary file alongside, syncs it and renames it over the target, so
/// readers see the old content or the new. On Windows it uses `MoveFileExW`, because a plain rename fails
/// while an indexer or antivirus holds the file.
///
/// A rename replaces the inode, so two properties are carried over by hand:
///
/// - a symlink at the end of the path is written through, even to a target that does not exist yet
///   (people link config files into a dotfiles repository);
/// - the old file's mode is applied before the rename, so a 0600 file does not widen.
///
/// Hard links are not preserved: these are files only the app creates and reads.
///
/// Do not use it for a destination the user named, such as a shell redirect: that must truncate in place,
/// and replacing the file would break links and special files like `/dev/tty`.
pub fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use atomicwrites::{AllowOverwrite, AtomicFile};

    let real = resolve_symlink(path);
    // Unix only: Windows has no permission bits to carry over, so do not even call `metadata` there.
    #[cfg(unix)]
    let mode = existing_mode(&real);

    AtomicFile::new(&real, AllowOverwrite)
        .write(|f| {
            f.write_all(bytes)?;
            #[cfg(unix)]
            if let Some(mode) = mode {
                use std::os::unix::fs::PermissionsExt;
                f.set_permissions(std::fs::Permissions::from_mode(mode))?;
            }
            Ok::<(), std::io::Error>(())
        })
        .map_err(|e| match e {
            atomicwrites::Error::Internal(e) | atomicwrites::Error::User(e) => e,
        })
}

/// The real path when the final component is a symlink (so the rename does not destroy the link).
///
/// `canonicalize` fails when the target does not exist, so relying on it alone would turn a
/// dangling symlink into a regular file (target just deleted, dotfiles repository not cloned
/// yet). In that case resolve `read_link` against the parent directory and create the target.
fn resolve_symlink(path: &std::path::Path) -> std::path::PathBuf {
    if !path.is_symlink() {
        return path.to_path_buf();
    }
    if let Ok(real) = std::fs::canonicalize(path) {
        return real;
    }
    // The link exists but its target does not. Resolve the target and create it there.
    if let Ok(target) = std::fs::read_link(path) {
        let real = if target.is_absolute() {
            target
        } else {
            path.parent()
                .unwrap_or(std::path::Path::new("."))
                .join(target)
        };
        if let Some(parent) = real.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        return real;
    }
    path.to_path_buf()
}

/// The mode of an existing file (a rename brings a new inode, so without this it reverts to the
/// umask default).
///
/// `st_mode` also carries file type bits (`S_IFREG` etc.). Linux and macOS `chmod` ignore them,
/// but POSIX leaves anything besides permission bits unspecified, so they are masked off here.
///
/// There is no non-Unix version: Windows has no permission bits and keeps no mode.
#[cfg(unix)]
fn existing_mode(path: &std::path::Path) -> Option<u32> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .ok()
        .map(|m| m.permissions().mode() & 0o7777)
}

// ────────────────────────────────────────────────────────────────────────
// Carrying over split UTF-8
// ────────────────────────────────────────────────────────────────────────

/// Length of the incomplete UTF-8 sequence at the end of `b` (0 if complete).
///
/// Looks back up to 3 bytes for a lead byte and returns that length if it is shorter than the
/// sequence requires. Invalid leads (only continuation bytes and so on) give 0: passing them
/// to `from_utf8_lossy` to become U+FFFD is better than holding them back, where they would
/// vanish silently. Callers should likewise emit a leftover as U+FFFD on flush.
///
/// Needed wherever a byte stream is decoded in chunks: valid UTF-8 breaks at a `write()` / read
/// boundary (PTY output, for example) on any platform.
#[must_use]
pub fn incomplete_utf8_tail(b: &[u8]) -> usize {
    let n = b.len();
    for back in 1..=n.min(3) {
        let need = match b[n - back] {
            0x00..=0x7F => 1,
            0xC2..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF4 => 4,
            _ => continue, // continuation byte or invalid lead: look further back
        };
        return if back < need { back } else { 0 };
    }
    0
}

#[cfg(test)]
mod write_atomic_tests {
    use super::write_atomic;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "argotty-write-atomic-{}-{name}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_and_replaces() {
        let path = scratch("replace").join("hermes.json");
        write_atomic(&path, b"{\"a\":1}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":1}");
        write_atomic(&path, b"{\"a\":2}").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{\"a\":2}");
    }

    /// Do not break people who symlink their settings into a dotfiles repository.
    #[cfg(unix)]
    #[test]
    fn writes_through_a_symlink_instead_of_replacing_it() {
        let dir = scratch("symlink");
        std::fs::create_dir_all(dir.join("dotfiles")).unwrap();
        let real = dir.join("dotfiles/hermes.json");
        std::fs::write(&real, b"old").unwrap();
        let link = dir.join("hermes.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"new").unwrap();

        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the symlink was replaced by a regular file"
        );
        assert_eq!(
            std::fs::read_to_string(&real).unwrap(),
            "new",
            "the write did not reach the target file"
        );
    }

    /// A symlink whose target does not exist yet creates the target and keeps the link
    /// (dotfiles repository not cloned / target just deleted).
    #[cfg(unix)]
    #[test]
    fn writes_through_a_dangling_symlink() {
        let dir = scratch("dangling");
        let real = dir.join("dotfiles/hermes.json"); // does not exist yet
        let link = dir.join("hermes.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_atomic(&link, b"new").unwrap();

        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink(),
            "the symlink was replaced by a regular file"
        );
        assert_eq!(
            std::fs::read_to_string(&real).unwrap(),
            "new",
            "nothing was created at the link target"
        );
    }

    /// Same for relative links (resolved from the link's location).
    #[cfg(unix)]
    #[test]
    fn writes_through_a_relative_dangling_symlink() {
        let dir = scratch("dangling-relative");
        let link = dir.join("hermes.json");
        std::os::unix::fs::symlink("dotfiles/hermes.json", &link).unwrap();

        write_atomic(&link, b"new").unwrap();

        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(
            std::fs::read_to_string(dir.join("dotfiles/hermes.json")).unwrap(),
            "new"
        );
    }

    /// Keeps the mode of the existing file.
    #[cfg(unix)]
    #[test]
    fn preserves_the_mode_of_an_existing_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = scratch("mode");
        let path = dir.join("hermes.json");
        std::fs::write(&path, b"old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();

        write_atomic(&path, b"new").unwrap();

        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    /// Leaves no temporary file behind.
    #[test]
    fn leaves_no_temp_file() {
        let dir = scratch("strays");
        write_atomic(&dir.join("hermes.json"), b"x").unwrap();
        let strays: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .filter(|n| n != "hermes.json")
            .collect();
        assert!(strays.is_empty(), "leftover files: {strays:?}");
    }
}


/// Pins the lead byte table itself.
#[cfg(test)]
mod incomplete_utf8_tail_tests {
    use super::incomplete_utf8_tail;

    #[test]
    fn a_complete_sequence_has_no_tail() {
        assert_eq!(incomplete_utf8_tail(b""), 0);
        assert_eq!(incomplete_utf8_tail(b"ascii"), 0);
        assert_eq!(incomplete_utf8_tail("日本".as_bytes()), 0);
        assert_eq!(incomplete_utf8_tail("🐚".as_bytes()), 0);
    }

    /// Splits a 3-byte character (U+65E5 = E6 97 A5).
    #[test]
    fn a_split_three_byte_character_leaves_its_prefix() {
        let hi = "日".as_bytes();
        assert_eq!(incomplete_utf8_tail(&hi[..1]), 1);
        assert_eq!(incomplete_utf8_tail(&hi[..2]), 2);
        let mut line = b"ok ".to_vec();
        line.extend_from_slice(&hi[..2]);
        assert_eq!(incomplete_utf8_tail(&line), 2);
    }

    /// A 4-byte character (U+1F41A = F0 9F 90 9A) carries over up to 3 bytes.
    #[test]
    fn a_split_four_byte_character_leaves_up_to_three_bytes() {
        let shell = "🐚".as_bytes();
        assert_eq!(incomplete_utf8_tail(&shell[..1]), 1);
        assert_eq!(incomplete_utf8_tail(&shell[..2]), 2);
        assert_eq!(incomplete_utf8_tail(&shell[..3]), 3);
    }

    /// Invalid leads are not held back: 0 is returned so they become U+FFFD.
    #[test]
    fn invalid_leads_are_not_carried() {
        assert_eq!(incomplete_utf8_tail(&[0x80, 0x80, 0x80]), 0);
        assert_eq!(incomplete_utf8_tail(&[0xFF]), 0);
        assert_eq!(incomplete_utf8_tail(&[0xC0]), 0);
    }
}
