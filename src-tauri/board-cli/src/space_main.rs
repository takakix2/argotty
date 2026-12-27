//! `argotty-space` — the space from a pane.
//!
//! It only touches the folder `~/.argo/space/`: placing, listing, removing. Carrying things up and down
//! is the app's (it holds the login, in its WebView; this CLI never sees a token). The one thing it asks
//! the app for is a file that was not downloaded (over 20 MB): it leaves a request in
//! `~/.argo/space-requests/` and waits for the file to appear.
//!
//! The folder rules are the app's own source (`#[path]`), so the CLI and the app cannot drift apart.

#[path = "../../src/atomic_io.rs"]
#[allow(dead_code)]
mod atomic_io;
#[path = "../../src/space_fs.rs"]
#[allow(dead_code)]
mod space_fs;
#[path = "../../src/repo_guide.rs"]
#[allow(dead_code)]
mod repo_guide;
#[path = "../../src/space_log.rs"]
#[allow(dead_code)]
mod space_log;

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use serde::Deserialize;

const USAGE: &str = "usage: argotty-space <command>
  put <file|folder> [--as <path>]   copy into the space (the original stays; a taken name becomes name (2)); Argotty carries it to your other devices
  ls                                what is in the space (files not downloaded here are marked)
  path [<path>]                     the full path of the space, or of a file in it: $(argotty-space path shot.png)
  get <path> [--no-wait]            make sure a file is here (asks Argotty to download it if it was too large to fetch by itself)
  rm <path>                         remove from the space (on every device, once Argotty syncs)
  guide                             print how to use the space (the section Argotty adds to a repository's AGENTS.md / CLAUDE.md)
The space is ~/.argo/space; signing in is done in Argotty (Settings → Profiles).";

/// How long `get` waits for the app to fetch a file (100 MB on a slow line).
const GET_TIMEOUT: Duration = Duration::from_secs(10 * 60);

fn home() -> Option<PathBuf> {
    ["HOME", "USERPROFILE"]
        .iter()
        .find_map(|k| std::env::var_os(k).filter(|v| !v.is_empty()))
        .map(PathBuf::from)
}

fn fail(code: u8, message: &str) -> ExitCode {
    let _ = writeln!(std::io::stderr(), "argotty-space: {message}");
    ExitCode::from(code)
}

/// The record the app keeps (`space.rs` `SpaceState`): only what `ls` and `get` need from it.
#[derive(Default, Deserialize)]
struct State {
    #[serde(default)]
    entries: BTreeMap<String, Entry>,
}
#[derive(Deserialize)]
struct Entry {
    path: String,
    rev: u64,
    #[serde(default)]
    pending: bool,
}

fn read_state(argo: &Path) -> State {
    std::fs::read_to_string(argo.join("space-state.toml"))
        .ok()
        .and_then(|t| toml::from_str(&t).ok())
        .unwrap_or_default()
}

/// A path as typed: '\' from Windows and a leading "./" are fine, and so is a path inside the space folder.
fn normalize(rel: &str, space: &Path) -> String {
    let p = Path::new(rel);
    let inside = p.strip_prefix(space).ok().map(|r| r.to_string_lossy().into_owned());
    let s = inside.unwrap_or_else(|| rel.to_owned()).replace('\\', "/");
    s.trim_start_matches("./").trim_matches('/').to_owned()
}

fn human(size: u64) -> String {
    match size {
        s if s >= 1024 * 1024 => format!("{:.1} MB", s as f64 / 1024.0 / 1024.0),
        s if s >= 1024 => format!("{:.1} KB", s as f64 / 1024.0),
        s => format!("{s} B"),
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(argo) = home().map(|h| h.join(".argo")) else {
        return fail(1, "cannot find the home directory");
    };
    let space = argo.join(space_fs::SPACE_DIR);
    let positional: Vec<&str> = args.iter().map(String::as_str).filter(|a| !a.starts_with("--")).collect();
    let flag_value = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();

    match positional.first().copied() {
        None | Some("help") => {
            println!("{USAGE}");
            ExitCode::SUCCESS
        }
        Some("guide") => {
            println!("{}", repo_guide::ARGOTTY.text);
            ExitCode::SUCCESS
        }
        Some("put") => {
            let as_path = flag_value("--as");
            let sources: Vec<&str> = positional[1..].iter().copied().filter(|p| Some(*p) != as_path.as_deref()).collect();
            if sources.is_empty() {
                return fail(2, &format!("put needs a file or a folder\n{USAGE}"));
            }
            if as_path.is_some() && sources.len() > 1 {
                return fail(2, "--as takes one source");
            }
            for src in sources {
                let dest = as_path.as_deref().map(|a| normalize(a, &space));
                match space_fs::copy_in(&space, Path::new(src), dest.as_deref()) {
                    Ok(placed) => {
                        log(&argo, "put", serde_json::json!({"from": src, "placed": placed}));
                        placed.iter().for_each(|p| println!("{}", space.join(p).display()));
                    }
                    Err(e) => {
                        log(&argo, "failed", serde_json::json!({"action": "put", "from": src, "error": e}));
                        return fail(1, &e);
                    }
                }
            }
            poke(&argo);
            ExitCode::SUCCESS
        }
        Some("ls") => {
            let scan = match space_fs::scan(&space, &Default::default()) {
                Ok(s) => s,
                Err(e) => return fail(1, &format!("{}: {e}", space.display())),
            };
            let here: std::collections::BTreeSet<String> = scan.files.iter().map(|f| space_fs::path_key(&f.path)).collect();
            for f in &scan.files {
                println!("{:>10}  {}", human(f.size), f.path);
            }
            for e in read_state(&argo).entries.values().filter(|e| e.pending && !here.contains(&space_fs::path_key(&e.path))) {
                println!("{:>10}  {}  (not downloaded: argotty-space get {})", "", e.path, e.path);
            }
            for s in &scan.skipped {
                println!("{:>10}  {}  (not carried: {})", "", s.path, s.reason.replace('_', " "));
            }
            ExitCode::SUCCESS
        }
        Some("path") => {
            match positional.get(1) {
                None => println!("{}", space.display()),
                Some(rel) => match space_fs::resolve(&space, &normalize(rel, &space)) {
                    Some(p) => println!("{}", p.display()),
                    None => return fail(2, &format!("{rel}: not a name the space can carry")),
                },
            }
            ExitCode::SUCCESS
        }
        Some("get") => {
            let Some(rel) = positional.get(1).map(|r| normalize(r, &space)) else {
                return fail(2, &format!("get needs a path\n{USAGE}"));
            };
            let Some(dest) = space_fs::resolve(&space, &rel) else {
                return fail(2, &format!("{rel}: not a name the space can carry"));
            };
            if dest.is_file() {
                println!("{}", dest.display());
                return ExitCode::SUCCESS;
            }
            let state = read_state(&argo);
            if !state.entries.get(&space_fs::path_key(&rel)).is_some_and(|e| e.pending || e.rev > 0) {
                return fail(1, &format!("{rel}: not in the space (argotty-space ls)"));
            }
            if let Err(e) = space_fs::request_download(&argo.join(space_fs::REQUESTS_DIR), &rel) {
                return fail(1, &format!("cannot leave the request: {e}"));
            }
            log(&argo, "download-requested", serde_json::json!({"path": rel}));
            if args.iter().any(|a| a == "--no-wait") {
                eprintln!("argotty-space: asked Argotty to download {rel}");
                return ExitCode::SUCCESS;
            }
            eprintln!("argotty-space: waiting for Argotty to download {rel} …");
            let started = Instant::now();
            while started.elapsed() < GET_TIMEOUT {
                if dest.is_file() {
                    println!("{}", dest.display());
                    return ExitCode::SUCCESS;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            fail(1, &format!("{rel}: not downloaded in {} minutes — is Argotty running and signed in?", GET_TIMEOUT.as_secs() / 60))
        }
        Some("rm") => {
            let Some(rel) = positional.get(1).map(|r| normalize(r, &space)) else {
                return fail(2, &format!("rm needs a path\n{USAGE}"));
            };
            match space_fs::resolve(&space, &rel) {
                Some(p) if p.is_file() => match space_fs::remove(&space, &rel) {
                    Ok(()) => {
                        log(&argo, "removed", serde_json::json!({"path": rel}));
                        poke(&argo);
                        ExitCode::SUCCESS
                    }
                    Err(e) => fail(1, &format!("{rel}: {e}")),
                },
                Some(_) => fail(1, &format!("{rel}: no such file in the space")),
                None => fail(2, &format!("{rel}: not a name the space can carry")),
            }
        }
        Some(other) => fail(2, &format!("unknown command: {other}\n{USAGE}")),
    }
}

/// One line in this computer's space log (`space_log.rs`, `source: argotty-space`). A log that cannot be written
/// never stops the command.
fn log(argo: &Path, event: &str, fields: serde_json::Value) {
    let fields = fields.as_object().cloned().unwrap_or_default();
    let _ = space_log::append(argo, "argotty-space", event, fields);
}

/// Ask the app to sync now (it reads requests whether or not its window is in front). Not being able to
/// leave the ask changes nothing that matters: the app also scans on its own.
fn poke(argo: &Path) {
    let _ = space_fs::request_sync(&argo.join(space_fs::REQUESTS_DIR));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_may_be_typed_many_ways() {
        let space = Path::new("/home/u/.argo/space");
        assert_eq!(normalize("./shot.png", space), "shot.png");
        assert_eq!(normalize("assets\\logo.svg", space), "assets/logo.svg");
        assert_eq!(normalize("/home/u/.argo/space/a/b.txt", space), "a/b.txt");
        assert_eq!(normalize("dir/", space), "dir");
    }
}
