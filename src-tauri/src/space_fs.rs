//! The space's folder (`~/.argo/space/`): what is in it, and putting things
//! into it. No HTTP, no login and no Tauri here — the CLI `argotty-space` reads this file with `#[path]`,
//! the same way `argotty-board` reads `board_store.rs`.
//!
//! The folder is the truth: dropping on the board, `argotty-space put` and a plain `cp` all only place a
//! file here, and the app's sync (`src/cloudSpace.ts`) carries it up.

use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SPACE_DIR: &str = "space";
/// Where the CLI leaves "please download this" for the app (only the app holds the login).
pub const REQUESTS_DIR: &str = "space-requests";

/// The same limits as the sync server, which is not part of this repository: keep them equal.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;
pub const MAX_NOTE_BYTES: u64 = 64 * 1024;

const MAX_PART_BYTES: usize = 255;
const MAX_PATH_BYTES: usize = 1024;
const MAX_DEPTH: usize = 16;
/// A file changed this recently may change again within the same mtime tick: hash it, don't trust the cache.
const FRESH_MS: u64 = 2_000;

// ── Names: the same rule as the sync server's. ──

fn is_device(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4
            && (stem.starts_with("com") || stem.starts_with("lpt"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
}

pub fn valid_part(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= MAX_PART_BYTES
        && !part.starts_with('.')
        && !part.ends_with('.')
        && part == part.trim()
        && !part.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        && !is_device(part)
}

pub fn valid_path(path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    path.len() <= MAX_PATH_BYTES && parts.len() <= MAX_DEPTH && parts.iter().all(|p| valid_part(p))
}

/// How paths are compared: case does not matter (macOS and Windows would make two names one file).
pub fn path_key(path: &str) -> String {
    path.to_lowercase()
}

/// Never carried, and not worth a word in the list: hidden files (`.DS_Store`, our own `.argotty-part-*`),
/// editors' and Office's temporary files.
pub fn is_ignored(name: &str) -> bool {
    name.starts_with('.') || name.starts_with("~$") || name.to_ascii_lowercase().ends_with(".tmp")
}

/// A folder a tool fills and can fill again: thousands of files, and not the person's work. By name, or by the
/// `CACHEDIR.TAG` such tools leave in it (cargo's `target` and others, <https://bford.info/cachedir/>).
/// The names are also in `src/spaceMerge.ts` (`REBUILT`).
pub fn is_rebuilt_dir(name: &str, path: &Path) -> bool {
    ["node_modules", "__pycache__"].iter().any(|n| name.eq_ignore_ascii_case(n)) || path.join("CACHEDIR.TAG").is_file()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// The bytes go to R2.
    File,
    /// A small Markdown text, kept in the list itself (its ```sh blocks are the commands).
    Note,
}

pub fn kind_for(path: &str, size: u64) -> Kind {
    if size <= MAX_NOTE_BYTES && path.to_ascii_lowercase().ends_with(".md") {
        Kind::Note
    } else {
        Kind::File
    }
}

// ── Reading the folder ──

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LocalEntry {
    /// Relative, '/' between folders, on every OS.
    pub path: String,
    pub size: u64,
    #[serde(rename = "mtimeMs")]
    pub mtime_ms: u64,
    pub sha256: String,
    pub kind: Kind,
    /// Text as git tells it (no NUL byte, valid UTF-8). A free space carries text only (`cloudSpace.ts`).
    pub text: bool,
    /// Only for notes.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Skipped {
    pub path: String,
    /// `invalid_name` (some OS cannot create it) / `too_large` / `link` (links are not followed) /
    /// `rebuilt` (a whole folder, [`is_rebuilt_dir`]).
    pub reason: &'static str,
}

/// The hash of each file as last read, so an unchanged file is not read again. `path_key` → line.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CacheLine {
    pub size: u64,
    #[serde(rename = "mtimeMs")]
    pub mtime_ms: u64,
    pub sha256: String,
    /// `None` in a cache written before this was kept: such a line is read again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<bool>,
}
pub type HashCache = BTreeMap<String, CacheLine>;

#[derive(Debug, Clone, Default, Serialize)]
pub struct Scan {
    pub files: Vec<LocalEntry>,
    pub skipped: Vec<Skipped>,
    /// Empty folders (the innermost ones). Shown on this device only: the sync carries files, and a folder
    /// reaches the other devices with the first file put in it.
    pub dirs: Vec<String>,
    #[serde(skip)]
    pub cache: HashCache,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    to_hex(&Sha256::digest(bytes))
}

pub fn sha256_file(path: &Path) -> io::Result<String> {
    Ok(read_file(path)?.0)
}

/// The sha256 of a file, and whether it is text (no NUL byte, valid UTF-8), in one read.
pub fn read_file(path: &Path) -> io::Result<(String, bool)> {
    let mut file = fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut text = TextCheck::default();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        text.feed(&buf[..n]);
    }
    Ok((to_hex(&hasher.finalize()), text.finish()))
}

/// Text as git tells it, fed in pieces: a character cut by a piece's end is carried to the next piece.
#[derive(Default)]
pub struct TextCheck {
    carry: Vec<u8>,
    binary: bool,
}

impl TextCheck {
    pub fn feed(&mut self, piece: &[u8]) {
        if self.binary {
            return;
        }
        if piece.contains(&0) {
            self.binary = true;
            return;
        }
        let mut bytes = std::mem::take(&mut self.carry);
        bytes.extend_from_slice(piece);
        match std::str::from_utf8(&bytes) {
            Ok(_) => {}
            // Cut in the middle of a character: keep its start for the next piece.
            Err(e) if e.error_len().is_none() => self.carry = bytes[e.valid_up_to()..].to_vec(),
            Err(_) => self.binary = true,
        }
    }

    pub fn finish(self) -> bool {
        !self.binary && self.carry.is_empty()
    }
}

/// Everything carried in `dir`, sorted by path. A missing folder is an empty space.
pub fn scan(dir: &Path, cache: &HashCache) -> io::Result<Scan> {
    let mut out = Scan::default();
    let now = now_ms();
    match fs::metadata(dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(out),
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    walk(dir, "", cache, now, &mut out, 0)?;
    out.files.sort_by(|a, b| a.path.cmp(&b.path));
    out.skipped.sort_by(|a, b| a.path.cmp(&b.path));
    out.dirs.sort();
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, cache: &HashCache, now: u64, out: &mut Scan, depth: usize) -> io::Result<()> {
    for item in fs::read_dir(dir)? {
        let item = item?;
        let Some(name) = item.file_name().to_str().map(str::to_owned) else {
            out.skipped.push(Skipped { path: format!("{prefix}{}", item.file_name().to_string_lossy()), reason: "invalid_name" });
            continue;
        };
        if is_ignored(&name) {
            continue;
        }
        let rel = format!("{prefix}{name}");
        // symlink_metadata: a link is reported, never followed (it could point anywhere on the disk).
        let meta = item.path().symlink_metadata()?;
        if meta.file_type().is_symlink() {
            out.skipped.push(Skipped { path: rel, reason: "link" });
            continue;
        }
        if !valid_part(&name) || (meta.is_dir() && depth + 1 >= MAX_DEPTH) {
            out.skipped.push(Skipped { path: rel, reason: "invalid_name" });
            continue;
        }
        if meta.is_dir() {
            if is_rebuilt_dir(&name, &item.path()) {
                out.skipped.push(Skipped { path: rel, reason: "rebuilt" });
                continue;
            }
            let before = (out.files.len(), out.skipped.len(), out.dirs.len());
            walk(&item.path(), &format!("{rel}/"), cache, now, out, depth + 1)?;
            // Nothing below it: an empty folder (only the innermost one; its parents come from its path).
            if (out.files.len(), out.skipped.len(), out.dirs.len()) == before {
                out.dirs.push(rel);
            }
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if !valid_path(&rel) {
            out.skipped.push(Skipped { path: rel, reason: "invalid_name" });
            continue;
        }
        let size = meta.len();
        if size > MAX_FILE_BYTES {
            out.skipped.push(Skipped { path: rel, reason: "too_large" });
            continue;
        }
        let mtime = mtime_ms(&meta);
        let key = path_key(&rel);
        let cached = cache
            .get(&key)
            .filter(|c| c.size == size && c.mtime_ms == mtime && now.saturating_sub(mtime) > FRESH_MS);
        let mut kind = kind_for(&rel, size);
        let mut body = None;
        let (sha256, text) = if kind == Kind::Note {
            // A note is small: read it, and hash what was read (one read, one truth).
            let bytes = fs::read(item.path())?;
            let hash = sha256_bytes(&bytes);
            let mut check = TextCheck::default();
            check.feed(&bytes);
            let text = check.finish();
            match String::from_utf8(bytes) {
                Ok(t) => body = Some(t),
                Err(_) => kind = Kind::File,
            }
            (hash, text)
        } else if let Some((c, text)) = cached.and_then(|c| c.text.map(|t| (c, t))) {
            (c.sha256.clone(), text)
        } else {
            read_file(&item.path())?
        };
        out.cache.insert(key, CacheLine { size, mtime_ms: mtime, sha256: sha256.clone(), text: Some(text) });
        out.files.push(LocalEntry { path: rel, size, mtime_ms: mtime, sha256, kind, text, body });
    }
    Ok(())
}

/// The empty folders, as [`scan`] lists them, without reading or hashing any file (for right after making one).
pub fn empty_dirs(dir: &Path) -> io::Result<Vec<String>> {
    fn walk(path: &Path, prefix: &str, out: &mut Vec<String>, depth: usize) -> io::Result<bool> {
        let mut any = false;
        for item in fs::read_dir(path)? {
            let item = item?;
            let name = item.file_name().to_string_lossy().into_owned();
            if is_ignored(&name) {
                continue;
            }
            any = true;
            let is_dir = item.file_type()?.is_dir(); // a link is not followed: it counts as something
            if is_dir && valid_part(&name) && depth + 1 < MAX_DEPTH && !is_rebuilt_dir(&name, &item.path()) {
                let rel = format!("{prefix}{name}");
                if !walk(&item.path(), &format!("{rel}/"), out, depth + 1)? {
                    out.push(rel);
                }
            }
        }
        Ok(any)
    }
    let mut out = Vec::new();
    match walk(dir, "", &mut out, 0) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
        Ok(_) => {}
    }
    out.sort();
    Ok(out)
}

// ── Writing into the folder ──

/// `dir/rel` when `rel` is a path the space carries; `None` otherwise (so nothing outside `dir` is touched).
pub fn resolve(dir: &Path, rel: &str) -> Option<PathBuf> {
    valid_path(rel).then(|| rel.split('/').fold(dir.to_path_buf(), |p, part| p.join(part)))
}

fn part_path(dest: &Path) -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    let name = format!(".argotty-part-{}-{nanos}", std::process::id());
    dest.parent().map(|p| p.join(&name)).unwrap_or_else(|| PathBuf::from(name))
}

/// Write `dest` from `reader` without ever leaving half a file under its name: into a hidden part file
/// next to it (the scan skips dot files), then renamed over it. Returns the sha256 of what was written.
pub fn write_streamed(dest: &Path, reader: &mut dyn Read) -> io::Result<String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let part = part_path(dest);
    let result = (|| {
        let mut file = fs::File::create(&part)?;
        let mut hasher = Sha256::new();
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            let n = reader.read(&mut buf)?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            file.write_all(&buf[..n])?;
        }
        file.sync_all()?;
        Ok::<String, io::Error>(to_hex(&hasher.finalize()))
    })();
    match result {
        Ok(hash) => {
            fs::rename(&part, dest).inspect_err(|_| {
                let _ = fs::remove_file(&part);
            })?;
            Ok(hash)
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

/// Copy a file or a folder from anywhere on the disk into the space, under `dest_rel` (its own name
/// when `None`). The original is left where it was. Returns the relative paths placed.
///
/// Refused before anything is written: a name some OS cannot create, a file over the limit, a link.
/// Folders that are not carried ([`is_rebuilt_dir`]) are left out.
pub fn copy_in(dir: &Path, src: &Path, dest_rel: Option<&str>) -> Result<Vec<String>, String> {
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("{}: no usable name", src.display()))?;
    let rel = dest_rel.map(|r| r.trim_matches('/').to_owned()).unwrap_or_else(|| name.to_owned());
    // Never over something already there: an overwrite would reach every device. `name (2).ext` instead.
    let is_dir = src.symlink_metadata().map(|m| m.is_dir()).unwrap_or(false);
    let rel = unique_rel(dir, &rel, is_dir);
    let mut plan = Vec::new();
    collect(src, &rel, &mut plan)?;
    if plan.is_empty() {
        return Err(format!("{}: nothing to copy", src.display()));
    }
    let mut placed = Vec::new();
    for (from, to) in plan {
        let dest = resolve(dir, &to).ok_or_else(|| format!("{to}: this name cannot be used on every OS"))?;
        let mut file = fs::File::open(&from).map_err(|e| format!("{}: {e}", from.display()))?;
        write_streamed(&dest, &mut file).map_err(|e| format!("{to}: {e}"))?;
        placed.push(to);
    }
    Ok(placed)
}

fn collect(src: &Path, rel: &str, plan: &mut Vec<(PathBuf, String)>) -> Result<(), String> {
    let meta = src.symlink_metadata().map_err(|e| format!("{}: {e}", src.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!("{}: links are not copied into the space", src.display()));
    }
    if meta.is_dir() {
        if src.file_name().is_some_and(|n| is_rebuilt_dir(&n.to_string_lossy(), src)) {
            return Ok(());
        }
        let mut items: Vec<_> = fs::read_dir(src)
            .map_err(|e| format!("{}: {e}", src.display()))?
            .filter_map(Result::ok)
            .collect();
        items.sort_by_key(|i| i.file_name());
        for item in items {
            let Some(name) = item.file_name().to_str().map(str::to_owned) else { continue };
            if is_ignored(&name) {
                continue;
            }
            collect(&item.path(), &format!("{rel}/{name}"), plan)?;
        }
        return Ok(());
    }
    if !valid_path(rel) {
        return Err(format!("{rel}: this name cannot be used on every OS"));
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err(format!("{rel}: over {} MB", MAX_FILE_BYTES / 1024 / 1024));
    }
    plan.push((src.to_path_buf(), rel.to_owned()));
    Ok(())
}

// ── Making, moving and copying inside the space (the space tab's menu, `boardSpace.ts`) ──

fn join(parent: &str, name: &str) -> String {
    let parent = parent.trim_matches('/');
    if parent.is_empty() { name.to_owned() } else { format!("{parent}/{name}") }
}

fn split_last(rel: &str) -> (&str, &str) {
    match rel.rfind('/') {
        Some(i) => (&rel[..i], &rel[i + 1..]),
        None => ("", rel),
    }
}

/// Whether `rel`'s name is taken in its folder, case ignored (the space treats `Shot.png` and `shot.png`
/// as one, as macOS and Windows would).
fn taken(dir: &Path, rel: &str) -> bool {
    let Some(path) = resolve(dir, rel) else { return false };
    let (Some(parent), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str())) else {
        return false;
    };
    let want = path_key(name);
    fs::read_dir(parent)
        .map(|items| items.filter_map(Result::ok).any(|i| i.file_name().to_str().map(path_key).as_deref() == Some(want.as_str())))
        .unwrap_or(false)
}

/// `rel`, or the first of `name (2).ext`, `name (3).ext` … that is free (a folder is numbered as a whole).
pub fn unique_rel(dir: &Path, rel: &str, is_dir: bool) -> String {
    if !taken(dir, rel) {
        return rel.to_owned();
    }
    let (parent, name) = split_last(rel);
    let (stem, ext) = match name.rfind('.') {
        Some(i) if !is_dir && i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (2..)
        .map(|n| join(parent, &format!("{stem} ({n}){ext}")))
        .find(|c| !valid_path(c) || !taken(dir, c))
        .unwrap_or_else(|| rel.to_owned())
}

/// A new folder `name` in `parent` (`""` is the top). Returns its path (numbered if the name is taken).
pub fn make_dir(dir: &Path, parent: &str, name: &str) -> Result<String, String> {
    let rel = join(parent, name.trim());
    if !valid_path(&rel) {
        return Err("invalid_path".to_owned());
    }
    let rel = unique_rel(dir, &rel, true);
    let path = resolve(dir, &rel).ok_or("invalid_path")?;
    fs::create_dir_all(path).map_err(|e| e.to_string())?;
    Ok(rel)
}

/// A new empty note `name` (`.md` added when missing) in `parent`. Returns its path.
pub fn new_note(dir: &Path, parent: &str, name: &str) -> Result<String, String> {
    let name = name.trim();
    let name = if name.to_ascii_lowercase().ends_with(".md") { name.to_owned() } else { format!("{name}.md") };
    let rel = join(parent, &name);
    if !valid_path(&rel) {
        return Err("invalid_path".to_owned());
    }
    let rel = unique_rel(dir, &rel, false);
    let path = resolve(dir, &rel).ok_or("invalid_path")?;
    write_streamed(&path, &mut io::empty()).map_err(|e| e.to_string())?;
    Ok(rel)
}

/// A file or folder of the space that is on this device, and whether it is a folder.
fn local(dir: &Path, rel: &str) -> Result<(PathBuf, bool), String> {
    let path = resolve(dir, rel).ok_or("invalid_path")?;
    let meta = path.symlink_metadata().map_err(|_| "not_here".to_owned())?;
    Ok((path, meta.is_dir()))
}

/// Move files and folders (`a/b.png`, `kit/`) into the folder `to` (`""` is the top). A name already there
/// is numbered, nothing is overwritten. Moving a folder into itself is refused. Returns where each went.
/// To the server this is a removal and an addition: the next sync uploads the moved files again.
pub fn move_into(dir: &Path, rels: &[String], to: &str) -> Result<Vec<String>, String> {
    let to = to.trim_matches('/');
    if !to.is_empty() && !valid_path(to) {
        return Err("invalid_path".to_owned());
    }
    let mut placed = Vec::new();
    for rel in rels {
        let rel = rel.trim_matches('/');
        let (src, is_dir) = local(dir, rel)?;
        if is_dir && (path_key(to) == path_key(rel) || path_key(to).starts_with(&format!("{}/", path_key(rel)))) {
            return Err("into_itself".to_owned());
        }
        let (from_parent, name) = split_last(rel);
        if path_key(from_parent) == path_key(to) {
            placed.push(rel.to_owned());
            continue;
        }
        let dest_rel = unique_rel(dir, &join(to, name), is_dir);
        let dest = resolve(dir, &dest_rel).ok_or("invalid_path")?;
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::rename(&src, &dest).map_err(|e| e.to_string())?;
        placed.push(dest_rel);
    }
    Ok(placed)
}

/// Copy something from outside the space into the folder `to` (`""` is the top), under a free name.
/// An empty folder is made as one (there is no file to carry it).
pub fn copy_in_to(dir: &Path, src: &Path, to: &str) -> Result<Vec<String>, String> {
    let to = to.trim_matches('/');
    if !to.is_empty() && !valid_path(to) {
        return Err("invalid_path".to_owned());
    }
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("{}: no usable name", src.display()))?;
    let dest_rel = join(to, name);
    match copy_in(dir, src, Some(&dest_rel)) {
        Err(_) if src.is_dir() && fs::read_dir(src).map(|mut i| i.next().is_none()).unwrap_or(false) => {
            Ok(vec![make_dir(dir, "", &dest_rel)?])
        }
        r => r,
    }
}

/// Move something from outside the space into the folder `to` (a paste after a file manager's Cut). The same
/// checks as a copy come first (no links, names every OS can use, the size limit) — a refusal leaves the source
/// as it was. On one disk it is a rename; across disks a copy, then only what was copied is removed (what the
/// space does not carry, such as `.DS_Store`, stays where it was).
pub fn move_in_to(dir: &Path, src: &Path, to: &str) -> Result<Vec<String>, String> {
    move_in(dir, src, to, true)
}

fn move_in(dir: &Path, src: &Path, to: &str, try_rename: bool) -> Result<Vec<String>, String> {
    let to = to.trim_matches('/');
    if !to.is_empty() && !valid_path(to) {
        return Err("invalid_path".to_owned());
    }
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("{}: no usable name", src.display()))?;
    let is_dir = src.symlink_metadata().map(|m| m.is_dir()).unwrap_or(false);
    let dest_rel = unique_rel(dir, &join(to, name), is_dir);
    let mut plan = Vec::new();
    collect(src, &dest_rel, &mut plan)?;
    let dest = resolve(dir, &dest_rel).ok_or("invalid_path")?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let placed: Vec<String> = if plan.is_empty() { vec![dest_rel.clone()] } else { plan.iter().map(|(_, r)| r.clone()).collect() };
    if try_rename && fs::rename(src, &dest).is_ok() {
        return Ok(placed);
    }
    if plan.is_empty() {
        make_dir(dir, "", &dest_rel)?;
    } else {
        copy_in(dir, src, Some(&dest_rel))?;
        for (from, _) in &plan {
            fs::remove_file(from).map_err(|e| format!("{}: {e}", from.display()))?;
        }
    }
    if is_dir {
        remove_empty_tree(src);
    }
    Ok(placed)
}

/// Remove the folders under `path` (and `path`) that are empty, deepest first. Anything left keeps its folder.
fn remove_empty_tree(path: &Path) {
    if let Ok(items) = fs::read_dir(path) {
        for item in items.filter_map(Result::ok) {
            if item.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                remove_empty_tree(&item.path());
            }
        }
    }
    let _ = fs::remove_dir(path);
}

/// Copy files and folders into the folder `to` (`""` is the top), as a file manager's copy and paste does:
/// into the same folder it makes `name (2).ext`. Returns the paths of what was made.
pub fn copy_within(dir: &Path, rels: &[String], to: &str) -> Result<Vec<String>, String> {
    let to = to.trim_matches('/');
    if !to.is_empty() && !valid_path(to) {
        return Err("invalid_path".to_owned());
    }
    let mut placed = Vec::new();
    for rel in rels {
        let rel = rel.trim_matches('/');
        let (src, is_dir) = local(dir, rel)?;
        let (_, name) = split_last(rel);
        let dest_rel = unique_rel(dir, &join(to, name), is_dir);
        if is_dir && path_key(&dest_rel).starts_with(&format!("{}/", path_key(rel))) {
            return Err("into_itself".to_owned());
        }
        match copy_in(dir, &src, Some(&dest_rel)) {
            Ok(files) => placed.extend(files),
            // An empty folder has nothing to copy: make the folder.
            Err(_) if is_dir && fs::read_dir(&src).map(|mut i| i.next().is_none()).unwrap_or(false) => {
                placed.push(make_dir(dir, "", &dest_rel)?);
            }
            Err(e) => return Err(e),
        }
    }
    Ok(placed)
}

/// Remove `rel` and the folders it leaves empty (up to, not including, `dir`). Already gone is fine.
pub fn remove(dir: &Path, rel: &str) -> io::Result<()> {
    let Some(path) = resolve(dir, rel) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a space path"));
    };
    match fs::remove_file(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    prune_parents(dir, &path);
    Ok(())
}

/// The folders above `path` that are left empty, up to (not including) `dir`.
fn prune_parents(dir: &Path, path: &Path) {
    let mut parent = path.parent();
    while let Some(p) = parent {
        if p == dir || !p.starts_with(dir) || fs::remove_dir(p).is_err() {
            break;
        }
        parent = p.parent();
    }
}

/// Remove an empty folder (and the folders that leaves empty). A folder with anything in it is refused —
/// its files go through the sync's delete, so the other devices lose them too. Already gone is fine.
pub fn remove_empty_dir(dir: &Path, rel: &str) -> Result<(), String> {
    let rel = rel.trim_matches('/');
    let path = resolve(dir, rel).ok_or("invalid_path")?;
    // Hidden leftovers (`.DS_Store`) do not make a folder full: the scan already calls it empty.
    if let Ok(items) = fs::read_dir(&path) {
        for item in items.filter_map(Result::ok) {
            let name = item.file_name().to_string_lossy().into_owned();
            let is_file = item.file_type().map(|t| t.is_file()).unwrap_or(false);
            if !(is_ignored(&name) && is_file) {
                return Err("not_empty".to_owned());
            }
            fs::remove_file(item.path()).map_err(|e| e.to_string())?;
        }
    }
    match fs::remove_dir(&path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    prune_parents(dir, &path);
    Ok(())
}

// ── Download requests from the CLI ──

/// Leave a request for the app to fetch `rel` (`argotty-space get`). One file per path, so asking twice is one request.
pub fn request_download(requests: &Path, rel: &str) -> io::Result<()> {
    fs::create_dir_all(requests)?;
    let name = format!("{}.request", sha256_bytes(path_key(rel).as_bytes()));
    crate::atomic_io::write_atomic(&requests.join(name), rel.as_bytes())
}

/// The name of the "sync now" request (`put` / `rm` leave it; the app reads requests whether or not its
/// window is in front, so what the CLI changed goes up within one tick instead of waiting for the next scan).
pub const SYNC_REQUEST: &str = "sync.poke";

/// Ask the app to sync soon (after `put` / `rm`). Several asks are one.
pub fn request_sync(requests: &Path) -> io::Result<()> {
    fs::create_dir_all(requests)?;
    crate::atomic_io::write_atomic(&requests.join(SYNC_REQUEST), b"")
}

/// What was asked for since the last look; the requests are removed (the app takes them once).
#[derive(Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Requests {
    /// Paths to download (`argotty-space get`).
    pub paths: Vec<String>,
    /// A sync was asked for (`put` / `rm`).
    pub sync: bool,
}

pub fn take_requests(requests: &Path) -> Requests {
    let mut out = Requests::default();
    let Ok(items) = fs::read_dir(requests) else { return out };
    for item in items.filter_map(Result::ok) {
        let path = item.path();
        if path.file_name().and_then(|n| n.to_str()) == Some(SYNC_REQUEST) {
            out.sync = true;
            let _ = fs::remove_file(&path);
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("request") {
            continue;
        }
        if let Ok(rel) = fs::read_to_string(&path) {
            if valid_path(rel.trim()) {
                out.paths.push(rel.trim().to_owned());
            }
        }
        let _ = fs::remove_file(&path);
    }
    out.paths.sort();
    out.paths.dedup();
    out
}

#[cfg(test)]
#[path = "space_fs/tests.rs"]
mod tests;
