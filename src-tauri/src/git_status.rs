//! One query of the git state shown in the footer.
//!
//! Runs `git --no-optional-locks -C <cwd> status --porcelain=v2 --branch` and returns the branch, ahead /
//! behind and change counts. Outside a repo, without git, or on timeout it is `None` (the footer shows nothing).
//!
//! - Keep `--no-optional-locks`: without it `git status` takes `index.lock` in the background and rewrites
//!   the index, so a `git commit` typed in a pane can fail with "index.lock exists".
//! - Cut off at [`TIMEOUT`] (huge repos and slow network drives must not hang it).
//! - macOS `/usr/bin/git` is a shim that, without the Command Line Tools, shows an install dialog.
//!   An app started from Finder has only that on its PATH, so look in the login shell's PATH, and when only
//!   `/usr/bin/git` exists, run it only after checking that the CLT are installed ([`resolve_git`]).
//! - Windows needs `CREATE_NO_WINDOW`, or a black window flashes on every run.

use serde::Serialize;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Upper limit of one query. Past it git is ended and the result is `None`.
const TIMEOUT: Duration = Duration::from_secs(2);

/// The git state shown in the footer (parsed from `--porcelain=v2 --branch`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    /// Branch name. `None` when detached.
    pub branch: Option<String>,
    /// First 7 characters of HEAD's commit. `None` in a repo without commits.
    pub oid: Option<String>,
    /// Only when there is an upstream (otherwise no ahead / behind).
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    /// Changed files (staged, unstaged, renames, conflicts).
    pub changed: u32,
    /// Of those, the conflicted ones.
    pub conflicted: u32,
    /// Files git does not track yet.
    pub untracked: u32,
}

/// Parses `git status --porcelain=v2 --branch` output. Only the start of each line is looked at; file names are not interpreted.
pub fn parse_porcelain_v2(out: &str) -> GitStatus {
    let mut s = GitStatus::default();
    for line in out.lines() {
        if let Some(rest) = line.strip_prefix("# branch.oid ") {
            if rest != "(initial)" {
                s.oid = Some(rest.chars().take(7).collect());
            }
        } else if let Some(rest) = line.strip_prefix("# branch.head ") {
            if rest != "(detached)" {
                s.branch = Some(rest.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            // `+<ahead> -<behind>`
            let mut it = rest.split_whitespace();
            s.ahead = it.next().and_then(|a| a.strip_prefix('+')).and_then(|a| a.parse().ok());
            s.behind = it.next().and_then(|b| b.strip_prefix('-')).and_then(|b| b.parse().ok());
        } else if line.starts_with("1 ") || line.starts_with("2 ") {
            s.changed += 1;
        } else if line.starts_with("u ") {
            s.changed += 1;
            s.conflicted += 1;
        } else if line.starts_with("? ") {
            s.untracked += 1;
        }
    }
    s
}

/// Where the git to use is. `None` if not found, or on macOS without the CLT (only the shim). Looked up once.
fn resolve_git() -> Option<PathBuf> {
    static GIT: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    GIT.get_or_init(|| {
        let app_path = std::env::var_os("PATH").unwrap_or_default();
        pick_git(
            cfg!(target_os = "macos"),
            |name| crate::pty::find_in_path(name, &app_path),
            || crate::pty::login_path_once().and_then(|p| crate::pty::find_in_path(git_exe(), &p)),
            macos_clt_installed,
        )
    })
    .clone()
}

fn git_exe() -> &'static str {
    if cfg!(windows) {
        "git.exe"
    } else {
        "git"
    }
}

/// The macOS shim (the one that shows a dialog without the Command Line Tools).
const MACOS_GIT_SHIM: &str = "/usr/bin/git";

/// The rule for choosing git (platform and lookups are arguments, so tests run without looking for the real one).
/// A non-shim git on the app's PATH wins. Otherwise (macOS) the login shell's PATH.
/// If there is still only the shim, use it only when the CLT are installed.
fn pick_git(
    macos: bool,
    in_app_path: impl Fn(&str) -> Option<PathBuf>,
    in_login_path: impl FnOnce() -> Option<PathBuf>,
    clt_installed: impl FnOnce() -> bool,
) -> Option<PathBuf> {
    let found = in_app_path(git_exe());
    if !macos {
        return found;
    }
    let is_shim = |p: &PathBuf| p.as_path() == std::path::Path::new(MACOS_GIT_SHIM);
    if let Some(p) = found.as_ref().filter(|p| !is_shim(p)) {
        return Some(p.clone());
    }
    match in_login_path() {
        Some(p) if !is_shim(&p) => Some(p),
        _ => clt_installed().then(|| PathBuf::from(MACOS_GIT_SHIM)),
    }
}

/// Whether the Command Line Tools (or Xcode) are selected and contain a real git.
/// `xcode-select -p` shows no dialog (unlike the `git` shim).
fn macos_clt_installed() -> bool {
    let Ok(out) = Command::new("/usr/bin/xcode-select").arg("-p").output() else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    !dir.is_empty() && std::path::Path::new(&dir).join("usr/bin/git").is_file()
}

/// The git state of `cwd`. `None` outside a repo, without git, on timeout or for an unreadable location.
pub fn query(cwd: &str) -> Option<GitStatus> {
    let mut cmd = git_command(cwd)?;
    cmd.args(["status", "--porcelain=v2", "--branch"]);
    run_with_timeout(cmd, TIMEOUT).map(|out| parse_porcelain_v2(&out))
}

/// A `Command` up to `git --no-optional-locks -C <cwd>` (append the subcommand).
/// `None` without git or when `cwd` is not an absolute directory. Also used by the board's changes / log (`git_view.rs`).
pub(crate) fn git_command(cwd: &str) -> Option<Command> {
    let git = resolve_git()?;
    let dir = std::path::Path::new(cwd);
    if !dir.is_absolute() || !dir.is_dir() {
        return None;
    }
    let mut cmd = Command::new(git);
    cmd.args(["--no-optional-locks", "-C", cwd])
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_PAGER", "cat")
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    hide_console_and_box(&mut cmd);
    Some(cmd)
}

/// Windows: no console window; Linux: strip the AppImage's sandbox environment (for git and the issue command).
pub(crate) fn hide_console_and_box(cmd: &mut Command) {
    #[cfg(target_os = "linux")]
    crate::appimage::apply(&crate::appimage::host_environment(std::env::vars_os()), cmd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(any(target_os = "linux", windows)))]
    let _ = cmd;
}

/// Runs and returns stdout if it finishes within `limit` (rc 0 and UTF-8 only). Otherwise ends it and returns `None`.
fn run_with_timeout(cmd: Command, limit: Duration) -> Option<String> {
    run_capture(cmd, limit)
        .filter(|(code, _)| *code == 0)
        .and_then(|(_, b)| String::from_utf8(b).ok())
}

/// Runs and returns (exit code, stdout) if it finishes within `limit`; otherwise ends it and returns `None`.
/// Output is drained on another thread (much output would fill the pipe and the child could not exit).
/// On timeout the reader thread is not joined: a grandchild started via a shell may still hold the pipe.
pub(crate) fn run_capture(mut cmd: Command, limit: Duration) -> Option<(i32, Vec<u8>)> {
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let out = reader.join().ok()?;
    Some((status.code().unwrap_or(-1), out))
}

/// For the frontend: the git state of `cwd` (`None` = show nothing). git blocks, so it runs off tokio.
#[tauri::command]
pub async fn git_status(cwd: String) -> Result<Option<GitStatus>, String> {
    tokio::task::spawn_blocking(move || query(&cwd))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_branch_with_upstream_and_changes() {
        let out = "\
# branch.oid 0123456789abcdef0123456789abcdef01234567
# branch.head main
# branch.upstream origin/main
# branch.ab +2 -1
1 .M N... 100644 100644 100644 aaaa bbbb src/a.ts
1 M. N... 100644 100644 100644 aaaa bbbb src/b.ts
2 R. N... 100644 100644 100644 aaaa bbbb R100 src/new.ts\tsrc/old.ts
? notes.txt
";
        assert_eq!(
            parse_porcelain_v2(out),
            GitStatus {
                branch: Some("main".into()),
                oid: Some("0123456".into()),
                ahead: Some(2),
                behind: Some(1),
                changed: 3,
                conflicted: 0,
                untracked: 1,
            }
        );
    }

    #[test]
    fn detached_no_upstream_and_a_conflict() {
        let out = "\
# branch.oid fedcba9876543210fedcba9876543210fedcba98
# branch.head (detached)
u UU N... 100644 100644 100644 100644 a b c both.txt
";
        let s = parse_porcelain_v2(out);
        assert_eq!(s.branch, None);
        assert_eq!(s.oid.as_deref(), Some("fedcba9"));
        assert_eq!((s.ahead, s.behind), (None, None), "no upstream ⇒ no ahead / behind");
        assert_eq!((s.changed, s.conflicted, s.untracked), (1, 1, 0));
    }

    #[test]
    fn a_fresh_repo_and_a_clean_one() {
        let fresh = parse_porcelain_v2("# branch.oid (initial)\n# branch.head main\n");
        assert_eq!(fresh.oid, None);
        assert_eq!(fresh.branch.as_deref(), Some("main"));
        let clean = parse_porcelain_v2("# branch.oid 1111111111\n# branch.head dev\n# branch.ab +0 -0\n");
        assert_eq!((clean.ahead, clean.behind, clean.changed, clean.untracked), (Some(0), Some(0), 0, 0));
    }

    #[test]
    fn a_file_name_that_looks_like_a_header_is_not_one() {
        // A file name never starts a line (it follows `1 ` / `? `), so a `# branch.head` inside a name is not read.
        let s = parse_porcelain_v2("# branch.head main\n? # branch.head evil\n");
        assert_eq!(s.branch.as_deref(), Some("main"));
        assert_eq!(s.untracked, 1);
    }

    #[test]
    fn picking_git_never_runs_the_macos_shim_without_the_tools() {
        let shim = || Some(PathBuf::from(MACOS_GIT_SHIM));
        let brew = || Some(PathBuf::from("/opt/homebrew/bin/git"));
        // Only the shim on the app's PATH -> the real one on the login shell's PATH.
        assert_eq!(pick_git(true, |_| shim(), brew, || false), brew());
        // Only the shim everywhere -> use it if the CLT exist, else nothing (no dialog).
        assert_eq!(pick_git(true, |_| shim(), shim, || true), shim());
        assert_eq!(pick_git(true, |_| shim(), shim, || false), None);
        assert_eq!(pick_git(true, |_| None, || None, || false), None);
        // A real git on the app's PATH is used as is (the login shell is not asked).
        assert_eq!(
            pick_git(true, |_| brew(), || panic!("must not ask the login shell"), || false),
            brew()
        );
        // Other than macOS, take whatever was found.
        assert_eq!(pick_git(false, |_| Some(PathBuf::from("/usr/bin/git")), || None, || false), shim());
    }

    /// With a real git: a repository made here is one, a temp dir is not. (Says nothing on a machine without git.)
    #[test]
    fn query_reads_a_real_repo() {
        let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let Some(git) = resolve_git() else {
            return;
        };
        // Its own repository: the sources may have been downloaded without one.
        let repo = tempfile::tempdir().expect("tempdir");
        for args in [
            &["init", "-q"][..],
            &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "t"],
        ] {
            let run = Command::new(&git).arg("-C").arg(repo.path()).args(args).status();
            assert!(run.expect("run git").success(), "git {args:?}");
        }
        let s = query(repo.path().to_str().unwrap()).expect("a repository");
        assert!(s.oid.is_some(), "{s:?}");
        let outside = std::env::temp_dir();
        assert_eq!(query(outside.to_str().unwrap()), None, "a temp dir is not in a repo");
        assert_eq!(query("relative/path"), None);
    }

    #[test]
    fn a_command_that_runs_past_the_limit_is_ended() {
        let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(unix)]
        {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", "sleep 5"]).stdout(Stdio::piped());
            let t = Instant::now();
            assert_eq!(run_with_timeout(cmd, Duration::from_millis(200)), None);
            assert!(t.elapsed() < Duration::from_secs(2), "{:?}", t.elapsed());
        }
    }
}
