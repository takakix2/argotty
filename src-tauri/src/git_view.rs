//! The board's changes / log / issues views. Read-only: nothing is staged or committed.
//!
//! - git is run the same way as in `git_status.rs` (`--no-optional-locks`, the same lookup, no
//!   console window on Windows, outside the AppImage environment on Linux).
//! - Contents (diffs, `git show`) are cut at [`MAX_BYTES`], and the cut is reported.
//! - Issues belong to the forge, not to git. Argotty has no forge API and no token: it runs the
//!   configured command in a login shell and shows its output (`issuesCommand`, e.g.
//!   `gh issue list --repo {owner}/{repo}`). When unset, `gh issue list` is tried only if origin is
//!   on GitHub.

use crate::git_status::{git_command, hide_console_and_box, run_capture};
use serde::Serialize;
use std::process::{Command, Stdio};
use std::time::Duration;

const GIT_TIMEOUT: Duration = Duration::from_secs(3);
/// The issues command goes over the network.
const ISSUES_TIMEOUT: Duration = Duration::from_secs(15);
/// Diffs and `git show` output are not shown beyond this (no megabytes into the webview).
pub const MAX_BYTES: usize = 200 * 1024;

/// One changed file, from HEAD to the working tree (staged changes included).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    /// Lines added / deleted; `None` for binaries. Lines of untracked files are not counted (`None`).
    pub added: Option<u32>,
    pub deleted: Option<u32>,
    pub untracked: bool,
}

/// Possibly cut text (`truncated`: cut at [`MAX_BYTES`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Text {
    pub text: String,
    pub truncated: bool,
}

fn clip(bytes: Vec<u8>) -> Text {
    let truncated = bytes.len() > MAX_BYTES;
    let mut end = bytes.len().min(MAX_BYTES);
    // Do not cut inside a UTF-8 character (continuation bytes are 10xxxxxx).
    while end > 0 && end < bytes.len() && (bytes[end] & 0xC0) == 0x80 {
        end -= 1;
    }
    Text { text: String::from_utf8_lossy(&bytes[..end]).into_owned(), truncated }
}

/// Reads `git diff --numstat -z HEAD` (`-z`: names verbatim; a rename is "from\0to").
pub fn parse_numstat_z(out: &[u8]) -> Vec<ChangedFile> {
    let mut files = Vec::new();
    let mut fields = out.split(|b| *b == 0).peekable();
    while let Some(head) = fields.next() {
        if head.is_empty() {
            continue;
        }
        let head = String::from_utf8_lossy(head);
        let mut parts = head.splitn(3, '\t');
        let (Some(a), Some(d), Some(rest)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        // For a rename the third field is empty and the next two are the old and new names.
        let path = if rest.is_empty() {
            let _from = fields.next();
            fields.next().map(|p| String::from_utf8_lossy(p).into_owned()).unwrap_or_default()
        } else {
            rest.to_string()
        };
        files.push(ChangedFile { path, added: a.parse().ok(), deleted: d.parse().ok(), untracked: false });
    }
    files
}

/// The base of a diff: `HEAD`, or the empty tree in a repository without commits, so that staged
/// files show as added (`diff HEAD` would fail there). The empty tree's name depends on the object
/// format (SHA-1 / SHA-256), so it is asked of `hash-object` (git knows it without writing it).
/// `None` outside a repository or on failure.
fn diff_base(cwd: &str) -> Option<String> {
    let mut head = git_command(cwd)?;
    head.args(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    if let Some((0, _)) = run_capture(head, GIT_TIMEOUT) {
        return Some("HEAD".into());
    }
    let mut empty = git_command(cwd)?;
    empty.args(["hash-object", "-t", "tree", "--stdin"]); // stdin is empty (`git_command` sets it to null)
    match run_capture(empty, GIT_TIMEOUT)? {
        (0, out) => Some(String::from_utf8_lossy(&out).trim().to_string()).filter(|h| !h.is_empty()),
        _ => None,
    }
}

/// The top of the working tree; `None` outside a repository or on failure.
/// The change list and the diffs are run from here: `diff --numstat` reports paths from the root,
/// while `ls-files --others` and `diff -- <path>` use paths relative to the current directory, so
/// from a subdirectory the two would mix.
pub(crate) fn repo_root(cwd: &str) -> Option<String> {
    let mut top = git_command(cwd)?;
    top.args(["rev-parse", "--show-toplevel"]);
    match run_capture(top, GIT_TIMEOUT)? {
        (0, out) => Some(String::from_utf8_lossy(&out).trim_end_matches(['\r', '\n']).to_string()).filter(|t| !t.is_empty()),
        _ => None,
    }
}

/// Changed files (paths from the repository root, `/`-separated). `None` outside a repository, without
/// git, or on timeout.
pub fn changes(cwd: &str) -> Option<Vec<ChangedFile>> {
    let root = repo_root(cwd)?;
    let cwd = root.as_str();
    let mut list = Vec::new();
    if let Some(base) = diff_base(cwd) {
        let mut diff = git_command(cwd)?;
        diff.args(["-c", "core.quotePath=false", "diff", "--numstat", "-z", base.as_str(), "--"]);
        if let Some((0, out)) = run_capture(diff, GIT_TIMEOUT) {
            list = parse_numstat_z(&out);
        }
    } // No base means outside a repository; the command below fails too and yields `None`.
    let mut untracked = git_command(cwd)?;
    untracked.args(["ls-files", "--others", "--exclude-standard", "-z"]);
    let (code, out) = run_capture(untracked, GIT_TIMEOUT)?;
    if code != 0 {
        return None;
    }
    list.extend(out.split(|b| *b == 0).filter(|p| !p.is_empty()).map(|p| ChangedFile {
        path: String::from_utf8_lossy(p).into_owned(),
        added: None,
        deleted: None,
        untracked: true,
    }));
    Some(list)
}

/// Accepts only relative paths inside the repository (no `..` or absolute paths that read outside).
fn safe_relative(path: &str) -> bool {
    let p = std::path::Path::new(path);
    !path.is_empty()
        && !p.is_absolute()
        && !path.starts_with(['/', '\\'])
        && p.components().all(|c| matches!(c, std::path::Component::Normal(_)))
}

/// The diff of one file, from HEAD to the working tree. An untracked file appears as entirely added.
pub fn file_diff(cwd: &str, path: &str, untracked: bool) -> Option<Text> {
    if !safe_relative(path) {
        return None;
    }
    let root = repo_root(cwd)?; // paths are from the root (as in `changes`)
    let cwd = root.as_str();
    let mut cmd = git_command(cwd)?;
    cmd.args(["-c", "core.quotePath=false", "diff", "--no-color", "--no-ext-diff"]);
    if untracked {
        // `--no-index` exits with 1 when the files differ.
        let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
        cmd.args(["--no-index", "--", null, path]);
    } else {
        let base = diff_base(cwd)?;
        cmd.args([base.as_str(), "--", path]);
    }
    let (code, out) = run_capture(cmd, GIT_TIMEOUT)?;
    (code == 0 || code == 1).then(|| clip(out))
}

/// One line of history (`git log --graph`). Only commit lines have a `hash` (graph-only lines do not).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    pub graph: String,
    pub hash: Option<String>,
    pub refs: String,
    pub subject: String,
}

/// Reads `--format` lines joined with `\x1f`. Graph-only lines get `hash: None`.
pub fn parse_log(out: &str) -> Vec<LogLine> {
    out.lines()
        .map(|line| match line.split_once('\x1f') {
            Some((graph, rest)) => {
                let mut f = rest.splitn(3, '\x1f');
                let hash = f.next().unwrap_or("").to_string();
                let refs = f.next().unwrap_or("").trim().to_string();
                let subject = f.next().unwrap_or("").to_string();
                LogLine { graph: graph.to_string(), hash: Some(hash).filter(|h| !h.is_empty()), refs, subject }
            }
            None => LogLine { graph: line.to_string(), hash: None, refs: String::new(), subject: String::new() },
        })
        .collect()
}

/// The last 50 commits (`--graph`).
pub fn log(cwd: &str) -> Option<Vec<LogLine>> {
    let mut cmd = git_command(cwd)?;
    cmd.args([
        "log",
        "--graph",
        "--no-color",
        "-n",
        "50",
        "--format=\x1f%h\x1f%D\x1f%s",
    ]);
    let (code, out) = run_capture(cmd, GIT_TIMEOUT)?;
    (code == 0).then(|| parse_log(&String::from_utf8_lossy(&out)))
}

/// One commit (`git show --stat --patch`). `hash` must be hex only, so nothing else reaches the arguments.
pub fn show(cwd: &str, hash: &str) -> Option<Text> {
    if hash.is_empty() || hash.len() > 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut cmd = git_command(cwd)?;
    cmd.args(["-c", "core.quotePath=false", "show", "--no-color", "--no-ext-diff", "--stat", "--patch", hash, "--"]);
    let (code, out) = run_capture(cmd, GIT_TIMEOUT)?;
    (code == 0).then(|| clip(out))
}

/// (owner, repo) from an origin URL, or `None`:
/// `host:o/r.git` / `git@github.com:o/r.git` / `https://github.com/o/r` / `ssh://git@h:222/o/r.git`
pub fn owner_repo(url: &str) -> Option<(String, String)> {
    let url = url.trim().trim_end_matches('/');
    let path = if let Some((_, rest)) = url.split_once("://") {
        rest.split_once('/').map(|(_, p)| p)?
    } else {
        url.rsplit_once(':').map(|(_, p)| p)?
    };
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut it = path.rsplit('/');
    let repo = it.next()?.to_string();
    let owner = it.next()?.to_string();
    let ok = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b));
    (ok(&owner) && ok(&repo)).then_some((owner, repo))
}

fn origin_url(cwd: &str) -> Option<String> {
    let mut cmd = git_command(cwd)?;
    cmd.args(["remote", "get-url", "origin"]);
    let (code, out) = run_capture(cmd, GIT_TIMEOUT)?;
    (code == 0).then(|| String::from_utf8_lossy(&out).trim().to_string())
}

/// The issues command to run, with `{owner}` / `{repo}` replaced (they hold only alphanumerics and
/// `._-`, so no quoting). When unset, `gh issue list` only for a GitHub origin; otherwise `None` (the
/// tab says nothing is configured).
pub fn issues_command(configured: &str, origin: Option<&str>) -> Option<String> {
    let (owner, repo) = origin.and_then(owner_repo).unzip();
    let template = if configured.trim().is_empty() {
        let github = origin.is_some_and(|u| u.contains("github.com"));
        if !github {
            return None;
        }
        "gh issue list --repo {owner}/{repo}"
    } else {
        configured.trim()
    };
    if (template.contains("{owner}") && owner.is_none()) || (template.contains("{repo}") && repo.is_none()) {
        return None;
    }
    Some(
        template
            .replace("{owner}", owner.as_deref().unwrap_or(""))
            .replace("{repo}", repo.as_deref().unwrap_or("")),
    )
}

/// Drops ANSI colour and cursor sequences, so coloured output of `gh` and friends becomes plain text.
pub fn strip_ansi(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    while let Some(&n) = chars.peek() {
                        chars.next();
                        if ('\x40'..='\x7e').contains(&n) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    while let Some(n) = chars.next() {
                        if n == '\x07' || (n == '\x1b' && chars.peek() == Some(&'\\')) {
                            chars.next_if_eq(&'\\');
                            break;
                        }
                    }
                }
                _ => {}
            }
        } else if c == '\r' || (c.is_control() && c != '\n' && c != '\t') {
            continue;
        } else {
            out.push(c);
        }
    }
    out
}

/// What the issues tab shows.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issues {
    /// The command that ran (`None`: nothing configured and origin is not GitHub).
    pub command: Option<String>,
    pub text: String,
    /// It ran but exited non-zero, or timed out.
    pub failed: bool,
}

/// Runs `issuesCommand` in a login shell in `cwd`, so the user's PATH and tokens apply.
pub fn issues(cwd: &str, configured: &str) -> Issues {
    let origin = origin_url(cwd);
    let Some(command) = issues_command(configured, origin.as_deref()) else {
        return Issues { command: None, text: String::new(), failed: false };
    };
    // Show stderr too ("no token" and the like) by redirecting it inside the shell.
    let script = format!("{command} 2>&1");
    let mut cmd = if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-Command", &script]);
        c
    } else {
        let mut c = Command::new(crate::pty::default_shell());
        c.args(["-l", "-c", &script]);
        c
    };
    cmd.current_dir(cwd)
        .env("NO_COLOR", "1")
        .env("GH_PAGER", "cat")
        .env("PAGER", "cat")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_console_and_box(&mut cmd);
    match run_capture(cmd, ISSUES_TIMEOUT) {
        Some((code, out)) => Issues { command: Some(command), text: strip_ansi(&clip(out).text), failed: code != 0 },
        None => Issues { command: Some(command), text: String::new(), failed: true },
    }
}

/// The web address of an issue. `template` (`issuesUrl`, with `{owner}` / `{repo}` / `{n}`) is used if
/// set; otherwise it is derived from origin: `https://host/o/r(.git)` becomes
/// `https://host/o/r/issues/n`, and GitHub over ssh becomes `https://github.com/o/r/issues/n`.
/// An ssh alias (`host:o/r.git`) says nothing about the web address, so `None` (set `issuesUrl`).
/// Only http(s) URLs are returned.
pub fn issue_url(template: &str, origin: Option<&str>, n: u64) -> Option<String> {
    let (owner, repo) = origin.and_then(owner_repo).unzip();
    let url = if !template.trim().is_empty() {
        let t = template.trim();
        if !t.contains("{n}")
            || (t.contains("{owner}") && owner.is_none())
            || (t.contains("{repo}") && repo.is_none())
        {
            return None;
        }
        t.replace("{owner}", owner.as_deref().unwrap_or(""))
            .replace("{repo}", repo.as_deref().unwrap_or(""))
            .replace("{n}", &n.to_string())
    } else {
        let origin = origin?.trim();
        let (owner, repo) = (owner?, repo?);
        let host = if let Some(rest) = origin.strip_prefix("https://").or_else(|| origin.strip_prefix("http://")) {
            rest.split('/').next()?.rsplit('@').next()?.to_string()
        } else if origin.contains("github.com") {
            "github.com".to_string()
        } else {
            return None;
        };
        if host.is_empty() || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:".contains(&b)) {
            return None;
        }
        format!("https://{host}/{owner}/{repo}/issues/{n}")
    };
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://")).then_some(url)
}

/// Modification times and sizes of the files under `.git` that change whenever git's state does, joined
/// into one string (stat only, no git process). commit / checkout / reset / add / fetch each change one
/// of `HEAD`, `index`, `logs/HEAD` (per worktree), `packed-refs` or `FETCH_HEAD` (shared). `None`
/// outside a repository. git is asked for the `.git` location once and the answer is cached.
pub fn stamp(cwd: &str) -> Option<String> {
    let (git_dir, common) = git_dirs(cwd)?;
    let mut out = String::new();
    for p in [
        git_dir.join("HEAD"),
        git_dir.join("index"),
        git_dir.join("logs").join("HEAD"),
        common.join("packed-refs"),
        common.join("FETCH_HEAD"),
    ] {
        match std::fs::metadata(&p) {
            Ok(m) => {
                let t = m
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_nanos());
                out.push_str(&format!("{t}:{};", m.len()));
            }
            Err(_) => out.push_str("-;"),
        }
    }
    Some(out)
}

/// (the worktree's git dir, the common git dir), or `None` outside a repository. "Outside" is cached for
/// 10 seconds too, so git is not run every second.
fn git_dirs(cwd: &str) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::time::Instant;
    type Entry = (Option<(std::path::PathBuf, std::path::PathBuf)>, Instant);
    static CACHE: Mutex<Option<HashMap<String, Entry>>> = Mutex::new(None);
    const OUTSIDE_TTL: Duration = Duration::from_secs(10);
    if let Some((dirs, at)) = CACHE.lock().ok()?.get_or_insert_with(HashMap::new).get(cwd).cloned() {
        // A found directory is kept as is; "outside" is asked again after a while (`git init` may have
        // run there). A repository that disappeared is asked again below.
        match dirs {
            Some(d) if d.0.is_dir() => return Some(d),
            None if at.elapsed() < OUTSIDE_TTL => return None,
            _ => {}
        }
    }
    let mut cmd = git_command(cwd)?;
    cmd.args(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
    let found = run_capture(cmd, GIT_TIMEOUT).and_then(|(code, out)| {
        if code != 0 {
            return None;
        }
        let text = String::from_utf8(out).ok()?;
        let mut lines = text.lines();
        Some((std::path::PathBuf::from(lines.next()?), std::path::PathBuf::from(lines.next()?)))
    });
    if let Ok(mut c) = CACHE.lock() {
        c.get_or_insert_with(HashMap::new).insert(cwd.to_string(), (found.clone(), Instant::now()));
    }
    found
}

// ─── Tauri commands (all wait on git, so they run off the tokio workers) ─────

#[tauri::command]
pub async fn git_stamp(cwd: String) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || stamp(&cwd)).await.map_err(|e| e.to_string())
}

/// Opens an issue on the web. Rust builds the address from `issuesUrl` in the config and from origin
/// (the webview cannot pass an address). Returns `true` if opened, `false` if no address can be built.
#[tauri::command]
pub async fn open_issue(
    app: tauri::AppHandle,
    cwd: String,
    number: u64,
    orchestrator: tauri::State<'_, crate::config::ConfigOrchestrator>,
) -> Result<bool, String> {
    let template = orchestrator.get().issues_url;
    let url = tokio::task::spawn_blocking(move || issue_url(&template, origin_url(&cwd).as_deref(), number))
        .await
        .map_err(|e| e.to_string())?;
    match url {
        Some(url) => crate::links::open_link(app, url).map(|()| true),
        None => Ok(false),
    }
}

#[tauri::command]
pub async fn git_changes(cwd: String) -> Result<Option<Vec<ChangedFile>>, String> {
    tokio::task::spawn_blocking(move || changes(&cwd)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_file_diff(cwd: String, path: String, untracked: bool) -> Result<Option<Text>, String> {
    tokio::task::spawn_blocking(move || file_diff(&cwd, &path, untracked))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_log(cwd: String) -> Result<Option<Vec<LogLine>>, String> {
    tokio::task::spawn_blocking(move || log(&cwd)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn git_show(cwd: String, hash: String) -> Result<Option<Text>, String> {
    tokio::task::spawn_blocking(move || show(&cwd, &hash)).await.map_err(|e| e.to_string())
}

/// The issue list. Rust reads the command from the config, so the webview cannot run arbitrary commands.
#[tauri::command]
pub async fn board_issues(
    cwd: String,
    orchestrator: tauri::State<'_, crate::config::ConfigOrchestrator>,
) -> Result<Issues, String> {
    let configured = orchestrator.get().issues_command;
    tokio::task::spawn_blocking(move || issues(&cwd, &configured))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "git_view/tests.rs"]
mod tests;
