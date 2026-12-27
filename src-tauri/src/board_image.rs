//! Pictures on the board: which path may be shown, and reading it (`![text](/full/path.png)`).
//!
//! A picture is a file on this computer, named by its full path. The page gets the bytes of that one file and
//! nothing else: it has no right to read files itself (no asset protocol).
//! Nothing is ever fetched. A picture from the web tells its server that the board was looked at, and its
//! address can carry text out. So URLs are refused, and so are Windows network paths (`\\server\share`): opening
//! one already talks to that server and can hand it the person's login.
//! - Only PNG / JPEG / WebP / GIF, told by their first bytes, not by the name. SVG is left out: it can pull in others.
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

/// The largest file read. A screenshot of a 5K screen is about 10 MB.
pub const MAX_BYTES: u64 = 30 * 1024 * 1024;

/// The file a picture names, or why it is not shown (`remote` / `relative`).
pub fn resolve(written: &str, home: Option<&Path>) -> Result<PathBuf, &'static str> {
    let is_slash = |c: Option<char>| matches!(c, Some('/' | '\\'));
    let mut chars = written.chars();
    if written.contains("://") || (is_slash(chars.next()) && is_slash(chars.next())) {
        return Err("remote");
    }
    if let Some(rest) = written.strip_prefix("~/").or_else(|| written.strip_prefix("~\\")) {
        return home.map(|h| h.join(rest)).ok_or("relative");
    }
    let path = PathBuf::from(written);
    if path.is_absolute() { Ok(path) } else { Err("relative") }
}

fn is_picture(head: &[u8]) -> bool {
    head.starts_with(b"\x89PNG\r\n\x1a\n")
        || head.starts_with(b"\xff\xd8\xff")
        || head.starts_with(b"GIF87a")
        || head.starts_with(b"GIF89a")
        || (head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP"))
}

/// The bytes of a picture, or why not (`missing` / `too-big` / `not-picture`).
pub fn read(path: &Path) -> Result<Vec<u8>, &'static str> {
    // Looked at before it is opened: opening a named pipe would wait for ever.
    let meta = fs::metadata(path).map_err(|_| "missing")?;
    if !meta.is_file() {
        return Err("not-picture");
    }
    if meta.len() > MAX_BYTES {
        return Err("too-big");
    }
    let mut file = fs::File::open(path).map_err(|_| "missing")?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    // Still capped: the file may grow while it is read.
    file.by_ref().take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "missing")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("too-big");
    }
    if is_picture(&bytes) { Ok(bytes) } else { Err("not-picture") }
}

/// Changes when the file does (empty while there is none): a picture made again under the same name is shown again.
pub fn stamp(path: &Path) -> String {
    let Ok(meta) = fs::metadata(path) else {
        return String::new();
    };
    let at = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok());
    format!("{}-{}", at.map_or(0, |d| d.as_nanos()), meta.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_that_leaves_this_computer_is_a_path() {
        for s in [
            "https://example.com/a.png",
            "http://example.com/a.png",
            "file://server/share/a.png",
            "//example.com/a.png",
            r"\\server\share\a.png",
            r"\\?\UNC\server\share\a.png",
            r"/\server\share\a.png",
        ] {
            assert_eq!(resolve(s, Some(Path::new("/home/me"))), Err("remote"), "{s}");
        }
    }

    #[test]
    fn full_paths_and_home_paths() {
        let home = std::env::temp_dir();
        assert_eq!(resolve("~/a b.png", Some(&home)), Ok(home.join("a b.png")));
        let full = home.join("a.png");
        assert_eq!(resolve(full.to_str().unwrap(), None), Ok(full));
        for s in ["a.png", "./a.png", "data:image/png;base64,AAAA", "", "~other/a.png"] {
            assert_eq!(resolve(s, Some(&home)), Err("relative"), "{s}");
        }
    }

    #[test]
    fn told_by_its_bytes_not_its_name() {
        let dir = std::env::temp_dir().join(format!("argotty-board-image-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let put = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            fs::write(&p, bytes).unwrap();
            p
        };
        for (name, head) in [
            ("a.txt", &b"\x89PNG\r\n\x1a\nrest"[..]),
            ("b.jpg", b"\xff\xd8\xff\xe0"),
            ("c.gif", b"GIF89a"),
            ("d.webp", b"RIFF\x10\0\0\0WEBPVP8 "),
        ] {
            assert_eq!(read(&put(name, head)).as_deref(), Ok(head), "{name}");
        }
        for (name, bytes) in [
            ("secret.png", &b"-----BEGIN PRIVATE KEY-----"[..]),
            ("x.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            ("sound.webp", b"RIFF\x10\0\0\0WAVEfmt "),
            ("empty.png", b""),
        ] {
            assert_eq!(read(&put(name, bytes)), Err("not-picture"), "{name}");
        }
        assert_eq!(read(&dir), Err("not-picture"));
        assert_eq!(read(&dir.join("none.png")), Err("missing"));
        let big = dir.join("big.png");
        fs::File::create(&big).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert_eq!(read(&big), Err("too-big"));

        let p = dir.join("c.gif");
        let before = stamp(&p);
        fs::write(&p, b"GIF89a again").unwrap();
        assert_ne!(stamp(&p), before);
        assert_eq!(stamp(&dir.join("none.png")), "");
        fs::remove_dir_all(&dir).unwrap();
    }
}
