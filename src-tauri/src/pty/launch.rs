//! Which program a pane starts, and in which directory.

/// The shell to start when none was asked for: `$SHELL`, else `/bin/bash`.
///
/// `$SHELL` is ignored on Windows: git-bash sets it to `/bin/bash.exe`, an MSYS path that
/// `CreateProcessW` cannot resolve.
///
/// The platform is an argument, not a `cfg`, so that the tests cover both on one machine.
pub(super) fn default_shell_for(unix: bool, shell_env: Option<&str>) -> String {
    if !unix {
        return "powershell.exe".to_string();
    }
    shell_env
        .filter(|s| !s.is_empty())
        .map_or_else(|| "/bin/bash".to_string(), str::to_owned)
}

pub(crate) fn default_shell() -> String {
    default_shell_for(cfg!(unix), std::env::var("SHELL").ok().as_deref())
}

/// The program and arguments that start a pane's shell. On macOS this goes through `login(1)`:
///
/// ```text
/// /usr/bin/login -flp <user> /bin/bash --noprofile --norc -c "exec -l '<shell>'"
/// ```
///
/// That gives a real login shell, listed in `who` / `last` and honoring `~/.hushlogin`.
///
/// - `-f`: no authentication (allowed for the logged-in user)
/// - `-l`: stay in the requested directory; `exec -l` adds the `-` to argv0 instead
/// - `-p`: keep the environment
///
/// `login` drops the shell's exit status, so `graceful` in `pty-exited` is always true on macOS. Without a
/// user name the shell is started with `-l`. Linux and Windows start it directly (Linux `login` needs root).
///
/// Platform and user are arguments so that tests can cover every form on one machine.
pub(super) fn launch_command_for(program: &str, macos: bool, user: Option<&str>) -> (String, Vec<String>) {
    match (macos, user.filter(|u| !u.is_empty())) {
        (true, Some(user)) => (
            "/usr/bin/login".to_string(),
            [
                "-flp",
                user,
                "/bin/bash",
                "--noprofile",
                "--norc",
                "-c",
                &format!("exec -l {}", sh_single_quote(program)),
            ]
            .map(str::to_owned)
            .to_vec(),
        ),
        (true, None) => (program.to_string(), vec!["-l".to_string()]),
        (false, _) => (program.to_string(), Vec::new()),
    }
}

/// Single-quotes a string so that `bash -c` reads it as one word (`'` becomes `'\''`).
pub(super) fn sh_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// The name of this process's user (for `login -f`): the password database, else `$USER`.
///
/// macOS only: only there does a pane go through `login`.
#[cfg(target_os = "macos")]
pub(super) fn current_user() -> Option<String> {
    // SAFETY: `getpwuid` returns a pointer to static storage. It is checked for NULL and copied at once.
    let from_db = unsafe {
        let pw = libc::getpwuid(libc::getuid());
        (!pw.is_null() && !(*pw).pw_name.is_null()).then(|| {
            std::ffi::CStr::from_ptr((*pw).pw_name)
                .to_string_lossy()
                .into_owned()
        })
    };
    from_db
        .filter(|u| !u.is_empty())
        .or_else(|| std::env::var("USER").ok().filter(|u| !u.is_empty()))
}

#[cfg(not(target_os = "macos"))]
pub(super) fn current_user() -> Option<String> {
    None
}

/// Whether the shell exists, checked before starting it.
///
/// `login` starts even when the shell is missing, and the pane then closes at once (taking the
/// window with it when it is the last one). Reporting a failed start instead lets the frontend
/// fall back to `$SHELL`.
pub(super) fn shell_is_launchable(program: &str, app_path: &std::ffi::OsStr) -> bool {
    if program.contains('/') {
        is_executable_file(std::path::Path::new(program))
    } else {
        find_in_path(program, app_path).is_some()
    }
}

/// Where to open a new pane. The frontend chooses (`src/paneStartDir.ts`) and Rust turns the choice
/// into a directory.
///
/// - `Launch` (the first pane): where the app was started from, or `$HOME` when the desktop shell
///   started it (launchd on macOS, explorer.exe on Windows)
/// - `Home` / `Inherit` (new tabs and splits): the `newTabCwd` setting
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StartIn {
    Launch,
    Home,
    Inherit {
        #[serde(rename = "sessionId")]
        session_id: String,
        /// Where the source pane's shell said it is (OSC 7 / OSC 9;9, `src/reportedCwd.ts`). The frontend
        /// sends it only when the process could not be read (Windows); [`inherit_dir`] prefers the process.
        #[serde(rename = "reportedCwd", default)]
        reported_cwd: Option<String>,
    },
}

/// The directory a new pane inherits: the source pane's process (where it can be read), else the
/// directory its shell reported — only if that is an absolute path to a directory that exists.
///
/// The reported path comes from the pane's output (any program can print OSC 7), so it is checked
/// again here: a relative path would resolve against the app's cwd, and a missing one would fail the
/// spawn.
pub(super) fn inherit_dir(
    process: Option<std::path::PathBuf>,
    reported: Option<&str>,
) -> Option<std::path::PathBuf> {
    process.or_else(|| {
        let reported = reported?;
        if reported.chars().any(char::is_control) {
            return None;
        }
        let path = std::path::PathBuf::from(reported);
        (path.is_absolute() && path.is_dir()).then_some(path)
    })
}

/// Turns a [`StartIn`] into a directory.
///
/// A missing candidate falls back to `$HOME`, then to the launch directory (the other way round
/// for a `Launch` from a shell). Everything is an argument so that the tests cover every case.
pub(super) fn start_dir_for(
    start_in: &StartIn,
    launched_by_desktop_shell: bool,
    launch_dir: Option<std::path::PathBuf>,
    home: Option<std::path::PathBuf>,
    inherited: Option<std::path::PathBuf>,
) -> Option<std::path::PathBuf> {
    match start_in {
        StartIn::Launch if !launched_by_desktop_shell => launch_dir.or(home),
        StartIn::Launch | StartIn::Home => home.or(launch_dir),
        StartIn::Inherit { .. } => inherited.or(home).or(launch_dir),
    }
}

/// Whether the desktop shell started the app, decided from the parent process, once.
///
/// - macOS: the parent is pid 1 (launchd), for Finder and for `open` in a terminal alike
/// - Windows: the parent is `explorer.exe` (Start menu, shortcut, Explorer, Run dialog, taskbar
///   pin); run from cmd or PowerShell, it is that shell
///
/// The cwd cannot decide this: someone who started the app after `cd /`, or from a prompt in
/// `system32`, expects the pane there.
///
/// Asked only once because the parent changes if the starting terminal closes first. On Linux the
/// GNOME launcher already sets the cwd to `$HOME`, so the launch directory is right there.
pub(super) fn launched_by_desktop_shell() -> bool {
    static DESKTOP_SHELL: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *DESKTOP_SHELL.get_or_init(|| {
        #[cfg(unix)]
        {
            std::os::unix::process::parent_id() == 1
        }
        #[cfg(windows)]
        {
            // Read the note a copy that updated itself left (`carry_the_launch_across_an_update`), and drop it
            // here: this runs before the first pane is started, so nothing started from this app inherits it.
            let carried = std::env::var_os(DESKTOP_LAUNCH_CARRIED).is_some();
            std::env::remove_var(DESKTOP_LAUNCH_CARRIED);
            desktop_launch(
                parent_process_name()
                    .as_deref()
                    .is_some_and(parent_is_desktop_shell),
                carried,
            )
        }
        #[cfg(not(any(unix, windows)))]
        {
            false
        }
    })
}

/// How a copy that is about to update itself tells the next one that it was started from the desktop.
///
/// On Windows an update is: this app starts the installer and exits, and the installer starts the new
/// version. The new version's parent is the installer, not `explorer.exe`, and its cwd is the one the old
/// version had -- the install directory when that one came from the Start menu. Read by the parent alone,
/// the first pane then opened in the install directory. A copy started from a shell must keep opening where
/// it was started, so the cwd cannot decide it; the old version says how it was started instead.
///
/// The installer and the new version inherit the environment. The new version reads this once and removes
/// it ([`launched_by_desktop_shell`]); panes are told to drop it as well ([`pane_env`]).
pub const DESKTOP_LAUNCH_CARRIED: &str = "ARGOTTY_LAUNCHED_FROM_DESKTOP";

/// Started from the desktop: the parent is the desktop shell, or the version this one replaced said
/// so.
#[cfg(any(windows, test))]
pub(super) fn desktop_launch(parent_is_shell: bool, carried: bool) -> bool {
    parent_is_shell || carried
}

/// Call before handing over to the installer (`updater.rs`): leave the note for the next version.
#[cfg(windows)]
pub(crate) fn carry_the_launch_across_an_update() {
    if launched_by_desktop_shell() {
        std::env::set_var(DESKTOP_LAUNCH_CARRIED, "1");
    }
}

/// The update did not happen after all: this copy lives on, so take the note back.
#[cfg(windows)]
pub(crate) fn drop_the_carried_launch() {
    std::env::remove_var(DESKTOP_LAUNCH_CARRIED);
}

/// Executable names of the Windows desktop shell.
/// The product uses this on Windows only; it is built for tests everywhere.
#[cfg(any(windows, test))]
pub(super) const DESKTOP_SHELL_PARENTS: &[&str] = &["explorer.exe"];

/// Whether a parent with this executable name is the desktop shell. Case is ignored (`Explorer.EXE`
/// also occurs).
#[cfg(any(windows, test))]
pub(super) fn parent_is_desktop_shell(parent: &str) -> bool {
    DESKTOP_SHELL_PARENTS
        .iter()
        .any(|p| parent.eq_ignore_ascii_case(p))
}

/// The executable name of the parent process (ToolHelp). `None` when there is no parent.
#[cfg(windows)]
pub(super) fn parent_process_name() -> Option<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let me = std::process::id();
    // SAFETY: as ToolHelp requires: take a snapshot, pass a `PROCESSENTRY32W` with `dwSize` set to
    // `Process32FirstW` / `Process32NextW`, then `CloseHandle`.
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut parent_pid = None;
        let mut names: Vec<(u32, String)> = Vec::new();
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let len = entry
                    .szExeFile
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(entry.szExeFile.len());
                let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if entry.th32ProcessID == me {
                    parent_pid = Some(entry.th32ParentProcessID);
                }
                names.push((entry.th32ProcessID, name));
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
        let ppid = parent_pid?;
        names
            .into_iter()
            .find(|(pid, _)| *pid == ppid)
            .map(|(_, n)| n)
    }
}

/// Turns the shell name in the settings into the program to start.
///
/// A name is looked up on the app's `PATH`, and an app started from Finder has only
/// `/usr/bin:/bin:/usr/sbin:/sbin`; `login -l` fixes `PATH` too late for that. So a bare name
/// missing from `app_path` is looked up on the `PATH` of the login shell. If it is not found there
/// either, the name is returned as is and the start fails.
///
/// Only macOS asks the login shell, and only when the app's `PATH` cannot answer, so that a start
/// from a terminal does not pay for it. `login_path` is an argument so that the tests need no shell.
pub(super) fn resolve_shell_program(
    shell: &str,
    macos: bool,
    app_path: &std::ffi::OsStr,
    login_path: impl FnOnce() -> Option<std::ffi::OsString>,
) -> String {
    if !macos || shell.contains('/') || find_in_path(shell, app_path).is_some() {
        return shell.to_string();
    }
    login_path()
        .and_then(|path| find_in_path(shell, &path))
        .map_or_else(|| shell.to_string(), |p| p.display().to_string())
}

/// The first executable file called `name` on `path`.
pub(crate) fn find_in_path(name: &str, path: &std::ffi::OsStr) -> Option<std::path::PathBuf> {
    std::env::split_paths(path)
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable_file(candidate))
}

#[cfg(unix)]
pub(super) fn is_executable_file(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

#[cfg(not(unix))]
pub(super) fn is_executable_file(path: &std::path::Path) -> bool {
    path.is_file()
}

/// Marks the `PATH` in the login shell's output, whatever else its startup files print.
pub(super) const LOGIN_PATH_MARK: &str = "__ARGOTTY_LOGIN_PATH__";

/// How long to wait for the login shell before giving up.
pub(super) const LOGIN_PATH_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// Runs `shell -l -i -c` and returns the `PATH` after the startup files have run.
///
/// `-i` is needed because directories such as `~/.local/bin` are often added in `.zshrc`, which
/// only interactive shells read. `printenv PATH` is an external command, so one line works in sh,
/// bash, zsh and fish (fish's `$PATH` is a list). A startup file that hangs is given up on after
/// `timeout`.
pub(super) fn ask_login_shell_for_path(
    shell: &str,
    timeout: std::time::Duration,
) -> Option<std::ffi::OsString> {
    use std::io::Read as _;
    use std::process::{Command, Stdio};

    let script = format!("echo {LOGIN_PATH_MARK}; printenv PATH; echo {LOGIN_PATH_MARK}");
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    // Read on another thread: `read_to_end` does not return without EOF, so the wait is out here.
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        let _ = tx.send(buf);
    });
    let Ok(out) = rx.recv_timeout(timeout) else {
        let _ = child.kill();
        let _ = child.wait();
        return None;
    };
    let _ = child.wait();
    path_between_marks(&String::from_utf8_lossy(&out)).map(std::ffi::OsString::from)
}

/// The single line between the two marks. `None` without the closing mark or when empty.
pub(super) fn path_between_marks(out: &str) -> Option<&str> {
    let mut lines = out.lines().map(|l| l.trim_end_matches('\r'));
    lines.by_ref().find(|l| *l == LOGIN_PATH_MARK)?;
    let path = lines.next()?;
    (lines.next()? == LOGIN_PATH_MARK && !path.is_empty()).then_some(path)
}

/// [`ask_login_shell_for_path`] with `$SHELL`, once per run of the app.
///
/// A failure is remembered too, so that a hanging startup file does not delay every new pane.
/// Changes to the startup files take effect after a restart of the app.
pub(crate) fn login_path_once() -> Option<std::ffi::OsString> {
    static LOGIN_PATH: std::sync::OnceLock<Option<std::ffi::OsString>> = std::sync::OnceLock::new();
    LOGIN_PATH
        .get_or_init(|| ask_login_shell_for_path(&default_shell(), LOGIN_PATH_TIMEOUT))
        .clone()
}
