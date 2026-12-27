//! The space's Tauri commands. What to do is decided by the page
//! (`src/spaceMerge.ts`); here is the folder (through `space_fs.rs`), this device's record and moving bytes
//! to and from R2 with the signed requests the Worker hands out. No login here: the page holds the token
//! and never gives it to Rust — a signed URL is all Rust ever sees.
//!
//! Two files, one writer each:
//! - `~/.argo/space-state.toml` — what was last in step (path, hash, rev), written by the page.
//! - `~/.argo/space-hash-cache.toml` — the hash of each file as last read, written only here.
//! Both are this device's own: never synced (the profile sync's `sync-state.toml` has the same rule).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::space_fs::{self, HashCache, Scan};

fn argo_dir() -> Result<PathBuf, String> {
    crate::config::argo_config_dir().ok_or_else(|| "cannot find the home directory".to_owned())
}

/// The space folder (`~/.argo/space`). Also handed to each pane as `ARGOTTY_SPACE` (`pty.rs`).
pub(crate) fn space_dir() -> Result<PathBuf, String> {
    Ok(argo_dir()?.join(space_fs::SPACE_DIR))
}

// ── This device's record (the page's) ──

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpaceEntry {
    pub path: String,
    pub hash: String,
    pub rev: u64,
    /// Known on the server, deliberately not downloaded (over the auto-download size). Its absence on
    /// disk is then not a delete.
    #[serde(default)]
    pub pending: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SpaceState {
    #[serde(default)]
    pub uid: String,
    /// The server the entries were agreed with. Entries agreed with another server (a dev server, before
    /// production) say nothing about this one: read against it, a file it lacks would look deleted there.
    #[serde(default)]
    pub server: String,
    #[serde(default, rename = "lastSyncedAt")]
    pub last_synced_at: u64,
    /// `path_key` → entry.
    #[serde(default)]
    pub entries: BTreeMap<String, SpaceEntry>,
}

fn read_toml<T: Default + for<'de> Deserialize<'de>>(path: &Path) -> T {
    std::fs::read_to_string(path).ok().and_then(|t| toml::from_str(&t).ok()).unwrap_or_default()
}

fn write_toml<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = toml::to_string_pretty(value).map_err(|e| e.to_string())?;
    crate::atomic_io::write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn space_read_state() -> SpaceState {
    argo_dir().map(|d| read_toml(&d.join("space-state.toml"))).unwrap_or_default()
}

#[tauri::command]
pub fn space_write_state(state: SpaceState) -> Result<(), String> {
    write_toml(&argo_dir()?.join("space-state.toml"), &state)
}

// ── The folder ──

#[derive(Debug, Serialize)]
pub struct SpaceScan {
    pub dir: String,
    #[serde(flatten)]
    pub scan: Scan,
}

/// What is in the folder now. Unchanged files are not read again (the hash cache).
#[tauri::command]
pub async fn space_scan() -> Result<SpaceScan, String> {
    let argo = argo_dir()?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = argo.join(space_fs::SPACE_DIR);
        let cache_path = argo.join("space-hash-cache.toml");
        #[derive(Default, Serialize, Deserialize)]
        struct CacheFile {
            #[serde(default)]
            files: HashCache,
        }
        let cache: CacheFile = read_toml(&cache_path);
        let scan = space_fs::scan(&dir, &cache.files).map_err(|e| format!("{}: {e}", dir.display()))?;
        if scan.cache != cache.files {
            write_toml(&cache_path, &CacheFile { files: scan.cache.clone() })?;
        }
        Ok(SpaceScan { dir: dir.to_string_lossy().into_owned(), scan })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn space_dir_path() -> Result<String, String> {
    Ok(space_dir()?.to_string_lossy().into_owned())
}

/// Drop on the board's space tab: copy each path in (a folder with what is in it). Returns what was placed.
#[tauri::command]
pub async fn space_copy_in(paths: Vec<String>, to: Option<String>) -> Result<Vec<String>, String> {
    let dir = space_dir()?;
    let to = to.unwrap_or_default(); // the folder to put them in (a drop on a folder row, a paste); "" is the top
    tauri::async_runtime::spawn_blocking(move || {
        let mut placed = Vec::new();
        for p in paths {
            placed.extend(space_fs::copy_in_to(&dir, &outside_path(&p), &to)?);
        }
        Ok(placed)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The file at `path` has to be what the plan was made from (`expected`: its hash, or `None` for "not
/// there"); a person may have saved it in the meantime, and that is never overwritten.
fn still_as_planned(dest: &Path, expected: Option<&str>) -> Result<(), String> {
    let now = match std::fs::metadata(dest) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
        Ok(_) => Some(space_fs::sha256_file(dest).map_err(|e| e.to_string())?),
    };
    if now.as_deref() == expected {
        Ok(())
    } else {
        Err("changed_locally".to_owned())
    }
}

#[tauri::command]
pub fn space_write_note(path: String, body: String, expected: Option<String>) -> Result<(), String> {
    let dir = space_dir()?;
    let dest = space_fs::resolve(&dir, &path).ok_or("invalid_path")?;
    still_as_planned(&dest, expected.as_deref())?;
    space_fs::write_streamed(&dest, &mut body.as_bytes()).map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn space_remove(path: String, expected: Option<String>) -> Result<(), String> {
    let dir = space_dir()?;
    let dest = space_fs::resolve(&dir, &path).ok_or("invalid_path")?;
    still_as_planned(&dest, expected.as_deref())?;
    space_fs::remove(&dir, &path).map_err(|e| e.to_string())
}

/// Move a file out of the space into `~/.argo/space-set-aside/`: it was deleted on another device and this
/// one still had it. Nothing there is overwritten; a taken name gets a number in front.
#[tauri::command]
pub fn space_set_aside(path: String, expected: String) -> Result<(), String> {
    set_aside(&argo_dir()?, &path, &expected)
}

fn set_aside(argo: &Path, path: &str, expected: &str) -> Result<(), String> {
    let dir = argo.join(space_fs::SPACE_DIR);
    let src = space_fs::resolve(&dir, path).ok_or("invalid_path")?;
    still_as_planned(&src, Some(expected))?;
    let aside = argo.join("space-set-aside");
    let plain = space_fs::resolve(&aside, path).ok_or("invalid_path")?;
    let name = plain.file_name().ok_or("invalid_path")?.to_string_lossy().into_owned();
    let dest = std::iter::once(plain.clone())
        .chain((2..).map(|n| plain.with_file_name(format!("{n}-{name}"))))
        .find(|p| !p.exists())
        .ok_or("no free name")?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(&src, &dest).map_err(|e| e.to_string())?;
    space_fs::remove(&dir, path).map_err(|e| e.to_string())
}

/// Move a file aside within the space (a conflict keeps this device's copy as `name (conflict).ext`).
/// `to` must not exist; `from` must still be what the plan was made from.
#[tauri::command]
pub fn space_rename(from: String, to: String, expected: String) -> Result<(), String> {
    let dir = space_dir()?;
    let src = space_fs::resolve(&dir, &from).ok_or("invalid_path")?;
    let dest = space_fs::resolve(&dir, &to).ok_or("invalid_path")?;
    still_as_planned(&src, Some(&expected))?;
    still_as_planned(&dest, None)?;
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&src, &dest).map_err(|e| e.to_string())
}

// ── The space tab's menu (`boardSpace.ts`): open, show in the folder, rename a folder ──

/// `rel` in the space (a folder may end in `/`; empty is the space folder itself).
fn space_target(rel: &str) -> Result<PathBuf, String> {
    let dir = space_dir()?;
    let rel = rel.trim_end_matches('/');
    if rel.is_empty() {
        return Ok(dir);
    }
    space_fs::resolve(&dir, rel).ok_or_else(|| "invalid_path".to_owned())
}

/// Open with the system's app (a folder opens in the file manager). Done here rather than with the
/// opener's JS call, so the page needs no permission to open arbitrary paths: only what is in the space.
#[tauri::command]
pub fn space_open(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = space_target(&path)?;
    app.opener().open_path(target.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Show it selected in the file manager.
#[tauri::command]
pub fn space_reveal(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let target = space_target(&path)?;
    app.opener().reveal_item_in_dir(target).map_err(|e| e.to_string())
}

/// Rename a folder in the space. `to` must not exist. What is inside goes along; the next sync sees
/// the old paths gone and the new ones there.
#[tauri::command]
pub fn space_rename_dir(from: String, to: String) -> Result<(), String> {
    let src = space_target(&from)?;
    let dest = space_target(&to)?;
    let dir = space_dir()?;
    if src == dir || dest == dir {
        return Err("invalid_path".to_owned());
    }
    if !std::fs::symlink_metadata(&src).map(|m| m.is_dir()).unwrap_or(false) {
        return Err("changed_locally".to_owned());
    }
    if std::fs::symlink_metadata(&dest).is_ok() {
        return Err("exists".to_owned());
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&src, &dest).map_err(|e| e.to_string())
}

/// A new folder `name` in `parent` (`""` is the top). Returns its path; a taken name is numbered.
/// An empty folder stays on this device until something is put in it (the sync carries files).
#[tauri::command]
pub fn space_mkdir(parent: String, name: String) -> Result<String, String> {
    space_fs::make_dir(&space_dir()?, &parent, &name)
}

/// One line in this computer's space log (`space_log.rs`): what the page did and what the sync did.
#[tauri::command]
pub fn space_log(event: String, fields: Option<serde_json::Map<String, serde_json::Value>>) -> Result<(), String> {
    crate::space_log::append(&argo_dir()?, "argotty", &event, fields.unwrap_or_default()).map_err(|e| e.to_string())
}

/// A path from the clipboard or a drop. Some sources hand over a URI's path still escaped (`Screenshot%20From…`,
/// seen with a Nautilus Cut on GNOME): when the path as given does not exist, try it with `file://` off and the
/// `%XX` decoded. A real name with `%` in it exists as given, so it is never rewritten.
fn outside_path(p: &str) -> std::path::PathBuf {
    let given = Path::new(p);
    if given.symlink_metadata().is_ok() {
        return given.to_path_buf();
    }
    let s = p.strip_prefix("file://").unwrap_or(p);
    match percent_decode(s) {
        Some(d) if Path::new(&d).symlink_metadata().is_ok() => d.into(),
        _ => given.to_path_buf(),
    }
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Move things from outside the space into `to` (a paste after a file manager's Cut).
#[tauri::command]
pub async fn space_move_in(paths: Vec<String>, to: String) -> Result<Vec<String>, String> {
    let dir = space_dir()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut placed = Vec::new();
        for p in paths {
            placed.extend(space_fs::move_in_to(&dir, &outside_path(&p), &to)?);
        }
        Ok(placed)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Whether the files on the clipboard were Cut (not Copied) in a file manager: then the one who pastes moves them.
/// GNOME (Nautilus and those that follow it) says so in `x-special/gnome-copied-files` ("cut" on the first line),
/// Windows Explorer in `Preferred DropEffect` (DROPEFFECT_MOVE = 2). Finder has no Cut for files. Unknown = a copy.
#[tauri::command]
pub fn space_clipboard_is_cut() -> bool {
    #[cfg(any(target_os = "linux", windows))]
    {
        use clipboard_rs::{Clipboard, ClipboardContext};
        let Ok(ctx) = ClipboardContext::new() else { return false };
        #[cfg(target_os = "linux")]
        return ctx.get_buffer("x-special/gnome-copied-files").map(|b| gnome_says_cut(&b)).unwrap_or(false);
        #[cfg(windows)]
        return ctx
            .get_buffer("Preferred DropEffect")
            .map(|b| b.len() >= 4 && u32::from_le_bytes([b[0], b[1], b[2], b[3]]) & 2 != 0)
            .unwrap_or(false);
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    false
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn gnome_says_cut(buffer: &[u8]) -> bool {
    buffer.split(|&b| b == b'\n').next().map(|l| l.trim_ascii() == b"cut").unwrap_or(false)
}

/// Remove an empty folder (one with files goes through the sync's delete, `deleteSpaceItems`).
#[tauri::command]
pub fn space_remove_dir(path: String) -> Result<(), String> {
    space_fs::remove_empty_dir(&space_dir()?, &path)
}

/// The empty folders now (they never start a sync, so the tab asks after making or removing one).
#[tauri::command]
pub async fn space_empty_dirs() -> Result<Vec<String>, String> {
    let dir = space_dir()?;
    tauri::async_runtime::spawn_blocking(move || space_fs::empty_dirs(&dir).map_err(|e| e.to_string()))
    .await
    .map_err(|e| e.to_string())?
}

/// A new empty note (`.md`) in `parent`. Returns its path.
#[tauri::command]
pub fn space_new_note(parent: String, name: String) -> Result<String, String> {
    space_fs::new_note(&space_dir()?, &parent, &name)
}

/// Move into the folder `to` (cut and paste, or a row dropped on a folder). Returns where each went.
#[tauri::command]
pub async fn space_move(paths: Vec<String>, to: String) -> Result<Vec<String>, String> {
    let dir = space_dir()?;
    tauri::async_runtime::spawn_blocking(move || space_fs::move_into(&dir, &paths, &to))
        .await
        .map_err(|e| e.to_string())?
}

/// Copy into the folder `to` (copy and paste inside the space). Returns what was made.
#[tauri::command]
pub async fn space_copy(paths: Vec<String>, to: String) -> Result<Vec<String>, String> {
    let dir = space_dir()?;
    tauri::async_runtime::spawn_blocking(move || space_fs::copy_within(&dir, &paths, &to))
        .await
        .map_err(|e| e.to_string())?
}

/// What `argotty-space get` asked for since the last look.
#[tauri::command]
pub fn space_take_requests() -> Result<space_fs::Requests, String> {
    Ok(space_fs::take_requests(&argo_dir()?.join(space_fs::REQUESTS_DIR)))
}

// ── Moving bytes to and from R2 ──

/// A signed request as the Worker hands it out.
#[derive(Debug, Clone, Deserialize)]
pub struct SignedRequest {
    pub url: String,
    pub method: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
}

fn client() -> Result<reqwest::Client, String> {
    // The same as the updater (tauri-plugin-updater): reqwest without a provider, ring installed once.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    reqwest::Client::builder()
        .user_agent(concat!("Argotty/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

fn with_headers(mut req: reqwest::RequestBuilder, headers: &BTreeMap<String, String>) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        req = req.header(k, v);
    }
    req
}

/// A transport error with its causes (reqwest's own text stops at "error sending request"; the OS answer —
/// refused, no route, a privacy prompt that was never answered — is further down the chain).
///
/// `without_url`: reqwest puts the whole URL in its text, and a signed URL's query is the signature.
fn describe(e: reqwest::Error) -> String {
    let e = e.without_url();
    let mut out = e.to_string();
    let mut cause = std::error::Error::source(&e);
    while let Some(c) = cause {
        out.push_str(": ");
        out.push_str(&c.to_string());
        cause = c.source();
    }
    out
}

/// The host a signed URL points at, for a log line (never the query: it carries the signature).
fn host_of(url: &str) -> String {
    reqwest::Url::parse(url)
        .ok()
        .map(|u| format!("{}://{}", u.scheme(), u.host_str().unwrap_or("")) + &u.port().map(|p| format!(":{p}")).unwrap_or_default())
        .unwrap_or_else(|| "?".into())
}

async fn failure(res: reqwest::Response) -> String {
    let status = res.status();
    let body = res.text().await.unwrap_or_default();
    format!("r2_{}: {}", status.as_u16(), body.chars().take(300).collect::<String>())
}

/// PUT the file at `path` to R2. The signed request carries the size and sha256 the Worker counted; if
/// the file changed since it was read, R2 refuses it and the next sync starts over.
#[tauri::command]
pub async fn space_upload(path: String, request: SignedRequest) -> Result<(), String> {
    if request.method != "PUT" {
        return Err("bad_request".into());
    }
    let src = space_fs::resolve(&space_dir()?, &path).ok_or("invalid_path")?;
    let file = tokio::fs::File::open(&src).await.map_err(|e| format!("{path}: {e}"))?;
    let body = reqwest::Body::wrap_stream(tokio_util::io::ReaderStream::new(file));
    let res = with_headers(client()?.put(&request.url), &request.headers)
        .body(body)
        .send()
        .await
        .map_err(describe);
    let outcome = match res {
        Ok(res) if res.status().is_success() => Ok(()),
        Ok(res) => Err(failure(res).await),
        Err(e) => Err(e),
    };
    // The page logs it too, but only in its own console; the terminal that started the app sees this.
    if let Err(e) = &outcome {
        eprintln!("[space] upload {path} -> {}: {e}", host_of(&request.url));
    }
    outcome
}

/// GET from R2 into `path`, only if what arrives hashes to `sha256` and the file there is still
/// `expected` (see `still_as_planned`). Written beside it first, then renamed over it.
#[tauri::command]
pub async fn space_download(
    path: String,
    request: SignedRequest,
    sha256: String,
    expected: Option<String>,
) -> Result<(), String> {
    if request.method != "GET" {
        return Err("bad_request".into());
    }
    let dest = space_fs::resolve(&space_dir()?, &path).ok_or("invalid_path")?;
    let parent = dest.parent().ok_or("invalid_path")?.to_path_buf();
    tokio::fs::create_dir_all(&parent).await.map_err(|e| e.to_string())?;
    let part = parent.join(format!(".argotty-part-{}-{}", std::process::id(), space_fs::sha256_bytes(path.as_bytes())));

    let result: Result<(), String> = async {
        let res = with_headers(client()?.get(&request.url), &request.headers)
            .send()
            .await
            .map_err(describe)?;
        if !res.status().is_success() {
            return Err(failure(res).await);
        }
        let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
        let mut hasher = Sha256::new();
        let mut written: u64 = 0;
        let mut stream = res.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| e.to_string())?;
            written += chunk.len() as u64;
            if written > space_fs::MAX_FILE_BYTES {
                return Err("too_large".into());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
        file.sync_all().await.map_err(|e| e.to_string())?;
        drop(file);
        let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        if got != sha256 {
            return Err("hash_mismatch".into());
        }
        let (dest2, expected2) = (dest.clone(), expected.clone());
        tauri::async_runtime::spawn_blocking(move || still_as_planned(&dest2, expected2.as_deref()))
            .await
            .map_err(|e| e.to_string())??;
        tokio::fs::rename(&part, &dest).await.map_err(|e| e.to_string())
    }
    .await;
    if let Err(e) = &result {
        let _ = tokio::fs::remove_file(&part).await;
        if e != "changed_locally" {
            eprintln!("[space] download {path} <- {}: {e}", host_of(&request.url));
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_escaped_path_is_decoded_only_when_the_given_one_is_missing() {
        let t = tempfile::tempdir().unwrap();
        let spaced = t.path().join("Screenshot From 1.png");
        std::fs::write(&spaced, "x").unwrap();
        let literal = t.path().join("100%20done.txt");
        std::fs::write(&literal, "y").unwrap();
        let dir = t.path().display().to_string();
        assert_eq!(outside_path(&format!("{dir}/Screenshot%20From%201.png")), spaced);
        assert_eq!(outside_path(&format!("file://{dir}/Screenshot%20From%201.png")), spaced);
        assert_eq!(outside_path(&format!("{dir}/100%20done.txt")), literal, "a real % name stays");
        assert_eq!(outside_path("/nope/a%2"), Path::new("/nope/a%2"));
        assert_eq!(percent_decode("%E3%83%A1%E3%83%A2"), Some("メモ".to_owned()));
    }

    #[test]
    fn gnome_marks_a_cut_on_the_first_line() {
        assert!(gnome_says_cut(b"cut\nfile:///home/u/a.png"));
        assert!(gnome_says_cut(b"cut\r\nfile:///home/u/a.png\n"));
        assert!(!gnome_says_cut(b"copy\nfile:///home/u/a.png"));
        assert!(!gnome_says_cut(b"file:///home/u/cut"));
        assert!(!gnome_says_cut(b""));
    }

    #[tokio::test]
    async fn a_transport_error_never_carries_the_signed_query() {
        // Nothing listens on port 9 here; the text keeps the cause and drops the URL (its query is the signature).
        let e = client().unwrap().get("http://127.0.0.1:9/k?X-Amz-Signature=secret").send().await.unwrap_err();
        let text = describe(e);
        assert!(!text.contains("secret") && !text.contains("X-Amz"), "{text}");
        assert!(text.contains("onnect"), "the cause is kept: {text}");
    }

    #[test]
    fn a_file_set_aside_leaves_the_space_and_overwrites_nothing() {
        let t = tempfile::tempdir().unwrap();
        let space = t.path().join(space_fs::SPACE_DIR);
        let file = space.join("a/b.txt");
        let put = |text: &str| {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, text).unwrap();
            space_fs::sha256_file(&file).unwrap()
        };
        let one = put("one");
        set_aside(t.path(), "a/b.txt", &one).unwrap();
        assert!(!file.exists());
        let two = put("two");
        assert_eq!(set_aside(t.path(), "a/b.txt", &one).unwrap_err(), "changed_locally");
        assert!(file.exists(), "a file that changed since the plan stays");
        set_aside(t.path(), "a/b.txt", &two).unwrap();
        let aside = t.path().join("space-set-aside/a");
        assert_eq!(std::fs::read_to_string(aside.join("b.txt")).unwrap(), "one");
        assert_eq!(std::fs::read_to_string(aside.join("2-b.txt")).unwrap(), "two");
    }

    #[test]
    fn the_record_reads_back_what_was_written_and_old_files_without_pending() {
        let t = tempfile::tempdir().unwrap();
        let path = t.path().join("space-state.toml");
        let mut state = SpaceState { uid: "u".into(), server: "https://s".into(), last_synced_at: 5, ..Default::default() };
        state.entries.insert("a.txt".into(), SpaceEntry { path: "A.txt".into(), hash: "h".into(), rev: 3, pending: true });
        write_toml(&path, &state).unwrap();
        assert_eq!(read_toml::<SpaceState>(&path), state);

        std::fs::write(&path, "uid = \"u\"\n[entries.\"b\"]\npath = \"b\"\nhash = \"h\"\nrev = 1\n").unwrap();
        assert!(!read_toml::<SpaceState>(&path).entries["b"].pending);
    }

    #[test]
    fn a_file_saved_in_the_meantime_is_never_overwritten() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("a.txt");
        assert!(still_as_planned(&f, None).is_ok());
        std::fs::write(&f, "mine").unwrap();
        assert_eq!(still_as_planned(&f, None).unwrap_err(), "changed_locally");
        assert!(still_as_planned(&f, Some(&space_fs::sha256_bytes(b"mine"))).is_ok());
        assert_eq!(still_as_planned(&f, Some("other")).unwrap_err(), "changed_locally");
    }
}
