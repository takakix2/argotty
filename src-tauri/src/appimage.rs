//! Keeps the AppImage's environment out of the shells.
//!
//! The AppImage's `AppRun` points this process at its mount (`LD_LIBRARY_PATH`, GTK / GIO / GStreamer
//! modules, `PYTHONHOME`, `PERLLIB`, `QT_PLUGIN_PATH`, …), and children inherit it. In a terminal every
//! child is the person's shell, where `python3` would then fail to start and host programs would load
//! older bundled libraries.
//!
//! Rather than a list of variable names, any entry pointing into the mount is removed from any variable.
//! Entries outside the mount stay, since `AppRun` prepends to what was already set. `AppRun` also changes
//! into `$APPDIR/usr`, keeping the original directory in `OWD` ([`launch_dir`]).
//!
//! Outside an AppImage nothing changes.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Set by the bundle, meaningful only inside it, and not pointing into the mount.
const BUNDLE_ONLY: &[&str] = &[
    "APPIMAGE",
    "ARGV0",
    "OWD",
    "GTK_THEME",
    "PYTHONDONTWRITEBYTECODE",
];

/// Lists a shell cannot do without: thinned but never removed, even when nothing is left.
const KEEP_EVEN_EMPTY: &[&str] = &["PATH", "XDG_DATA_DIRS"];

/// What to change in the environment a child would inherit.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct HostEnv {
    pub set: Vec<(String, OsString)>,
    pub unset: Vec<String>,
}

impl HostEnv {
    /// The value `name` will have in the child, if this changes it.
    pub fn value(&self, name: &str) -> Option<&OsStr> {
        self.set
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_os_str())
    }
}

/// `value` without the entries inside the mount (a single path is a list of one).
fn without_mount(value: &OsStr, appdir: &Path) -> OsString {
    let kept: Vec<_> = std::env::split_paths(value)
        .filter(|dir| !dir.starts_with(appdir))
        .collect();
    std::env::join_paths(kept).unwrap_or_else(|_| value.to_owned())
}

fn get<'a>(vars: &'a [(OsString, OsString)], name: &str) -> Option<&'a OsStr> {
    vars.iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_os_str())
        .filter(|v| !v.is_empty())
}

/// The changes that give a child the host's environment, from the whole environment `vars`
/// (`std::env::vars_os()` in the app, a table in tests). Empty outside an AppImage.
pub fn host_environment(vars: impl IntoIterator<Item = (OsString, OsString)>) -> HostEnv {
    let vars: Vec<_> = vars.into_iter().collect();
    let mut env = HostEnv::default();
    if get(&vars, "APPIMAGE").is_none() {
        return env;
    }
    let appdir = get(&vars, "APPDIR").map(PathBuf::from);
    for (name, value) in &vars {
        let name = name.to_string_lossy().into_owned();
        if BUNDLE_ONLY.contains(&name.as_str()) {
            env.unset.push(name);
            continue;
        }
        // Without the mount the entries cannot be told apart: only the known names above go.
        let Some(appdir) = &appdir else { continue };
        let thinned = without_mount(value, appdir);
        if thinned == *value {
            continue;
        }
        if thinned.is_empty() && !KEEP_EVEN_EMPTY.contains(&name.as_str()) {
            env.unset.push(name);
        } else {
            env.set.push((name, thinned));
        }
    }
    env
}

/// Opens `target` with the person's own apps through `xdg-open`, given the host's environment.
/// `None` outside an AppImage, where the opener plugin's way works as it is (it would hand the
/// mount's libraries to `xdg-open` inside one).
#[cfg(target_os = "linux")]
pub fn open_with_host_apps(target: &str) -> Option<Result<(), String>> {
    let env = host_environment(std::env::vars_os());
    std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())?;
    let mut command = std::process::Command::new("xdg-open");
    command.arg(target);
    apply(&env, &mut command);
    Some(match command.spawn() {
        Ok(mut child) => {
            // xdg-open can wait for the app it starts, and an unreaped child stays a zombie.
            std::thread::spawn(move || child.wait());
            Ok(())
        }
        Err(e) => Err(format!("xdg-open: {e}")),
    })
}

/// Puts `env` on what `command` will inherit.
#[cfg(any(target_os = "linux", test))]
pub(crate) fn apply(env: &HostEnv, command: &mut std::process::Command) {
    for name in &env.unset {
        command.env_remove(name);
    }
    for (name, value) in &env.set {
        command.env(name, value);
    }
}

/// The AppImage file this process runs from. `None` outside one.
#[cfg(target_os = "linux")]
fn current() -> Option<OsString> {
    std::env::var_os("APPIMAGE").filter(|path| !path.is_empty())
}

/// Starts the AppImage again and ends this process, the way out of an update. Through the image
/// file, which is the new version by now — `app.restart()` would start the old binary inside the
/// old mount. `None` outside an AppImage (the caller restarts the usual way).
#[cfg(target_os = "linux")]
pub fn relaunch(app: &tauri::AppHandle) -> Option<std::convert::Infallible> {
    let image = current()?;
    // One line in the journal per restart after an update, so the updates can be counted and each
    // paired with the `exit:` line that follows it.
    eprintln!(
        "[argotty] update: restarting after an update from={}",
        env!("CARGO_PKG_VERSION")
    );
    end_web_helpers();
    let mut command = std::process::Command::new(&image);
    command.args(std::env::args_os().skip(1));
    // The new app starts where this one was started (AppRun changes into the mount and keeps it in OWD).
    if let Some(dir) = launch_dir(std::env::vars_os(), None) {
        command.current_dir(dir);
    }
    apply(&host_environment(std::env::vars_os()), &mut command);
    match command.spawn() {
        Ok(_) => {
            app.cleanup_before_exit();
            std::process::exit(0);
        }
        // The update is in place: it takes effect at the next start.
        Err(e) => {
            eprintln!("argotty: could not start again after the update: {e}");
            None
        }
    }
}

/// Keeps a restart from pinning the AppImage it replaces. The AppImage's
/// runtime stays alive, holding its mount and image file, until every copy of a pipe it hands to the
/// app is closed, and anything the app starts inherits that pipe. The pipe must stay open here, so
/// only the next `exec` drops it. Call first, while the inherited descriptors are the only ones.
/// The panes' shells never had it: portable-pty closes every other descriptor in the child.
#[cfg(target_os = "linux")]
pub fn stop_passing_on_descriptors() {
    if current().is_none() {
        return;
    }
    // Not fatal: without /proc this only leaves the old runtime running until the new one ends.
    let Ok(entries) = std::fs::read_dir("/proc/self/fd") else {
        return;
    };
    let descriptors: Vec<i32> = entries
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse().ok())
        .collect();
    for fd in descriptors.into_iter().filter(|fd| *fd > 2) {
        // SAFETY: fcntl with these commands only reads and sets a flag. A stale descriptor (the
        // directory listing's own) returns an error, which leaves nothing to do.
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFD);
            if flags >= 0 {
                libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
            }
        }
    }
}

/// How long the web view's helpers get to go after being asked, before they are forced.
#[cfg(target_os = "linux")]
const HELPERS_GRACE: std::time::Duration = std::time::Duration::from_millis(1500);
#[cfg(target_os = "linux")]
const HELPERS_POLL: std::time::Duration = std::time::Duration::from_millis(50);

/// Ends the web view's helper processes before this process exits. They
/// run from the AppImage's mount, which goes away as soon as this process exits now that nothing
/// else holds it ([`stop_passing_on_descriptors`]). A helper still running then faults on its next
/// page of code with SIGBUS and leaves a core dump behind, on every close and every update.
/// The two come as a pair: either alone is worse than neither.
#[cfg(target_os = "linux")]
pub fn end_web_helpers() {
    if current().is_none() {
        return;
    }
    let me = std::process::id();
    let polls = (HELPERS_GRACE.as_millis() / HELPERS_POLL.as_millis()) as u32;
    let report = end_helpers_with(
        &mut || webkit_descendants(me),
        &mut signal,
        &alive,
        &|| std::thread::sleep(HELPERS_POLL),
        polls,
        HELPERS_ROUNDS,
    );
    // One line in the journal (`Argotty.desktop`) on every exit from an AppImage, so a SIGBUS core
    // can be matched with what happened here.
    eprintln!(
        "[argotty] exit: web helpers found={} killed={} rounds={} left={}",
        report.found, report.killed, report.rounds, report.left
    );
}

/// How many times to look again: WebKit can start a new helper while the window is torn down, and
/// one that is not on the list outlives this process and faults on the unmounted image.
#[cfg(any(target_os = "linux", test))]
const HELPERS_ROUNDS: u32 = 5;

/// What [`end_helpers_with`] did.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct HelpersEnded {
    pub found: usize,
    pub killed: usize,
    pub rounds: u32,
    pub left: usize,
}

#[cfg(any(target_os = "linux", test))]
const SIGTERM: i32 = 15;
#[cfg(any(target_os = "linux", test))]
const SIGKILL: i32 = 9;

/// Ends every live helper `scan` finds, then scans again until none is left (at most `rounds`
/// times), since a helper can appear after the first list was taken (its parent already gone). A helper
/// that does not go on SIGTERM within `polls` pauses gets SIGKILL, and is waited for too. Zombies are
/// not alive (they hold no mapping), so they do not keep the loop going.
#[cfg(any(target_os = "linux", test))]
pub fn end_helpers_with(
    scan: &mut dyn FnMut() -> Vec<u32>,
    send: &mut dyn FnMut(&[u32], i32),
    alive: &dyn Fn(u32) -> bool,
    pause: &dyn Fn(),
    polls: u32,
    rounds: u32,
) -> HelpersEnded {
    let mut report = HelpersEnded::default();
    let live = |pids: Vec<u32>| pids.into_iter().filter(|p| alive(*p)).collect::<Vec<_>>();
    let wait = |pids: &[u32]| {
        let mut n = 0;
        while n < polls && pids.iter().any(|p| alive(*p)) {
            pause();
            n += 1;
        }
    };
    while report.rounds < rounds {
        let ours = live(scan());
        if ours.is_empty() {
            break;
        }
        report.rounds += 1;
        report.found += ours.len();
        send(&ours, SIGTERM);
        wait(&ours);
        let stuck = live(ours);
        if !stuck.is_empty() {
            report.killed += stuck.len();
            send(&stuck, SIGKILL);
            wait(&stuck);
        }
    }
    report.left = live(scan()).len();
    report
}

/// Only WebKit's helpers, read from /proc: anything else started on purpose (the panes' shells and
/// what runs in them) must be left alone.
#[cfg(target_os = "linux")]
fn webkit_descendants(root: u32) -> Vec<u32> {
    let Ok(entries) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let table: Vec<(u32, u32, String)> = entries
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            let (ppid, comm) = parse_stat(&stat)?;
            Some((pid, ppid, comm))
        })
        .collect();
    let mut found = Vec::new();
    let mut seen = Vec::new();
    let mut frontier = vec![root];
    while let Some(parent) = frontier.pop() {
        for (pid, ppid, comm) in &table {
            if *ppid == parent && !seen.contains(pid) {
                seen.push(*pid);
                frontier.push(*pid);
                if comm.starts_with("WebKit") {
                    found.push(*pid);
                }
            }
        }
    }
    found
}

/// `pid (comm) state ppid ...`, where comm may itself contain spaces and parentheses.
#[cfg(any(target_os = "linux", test))]
fn parse_stat(stat: &str) -> Option<(u32, String)> {
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    let comm = stat.get(open + 1..close)?.to_string();
    let mut rest = stat.get(close + 1..)?.split_whitespace();
    let _state = rest.next()?;
    let ppid = rest.next()?.parse().ok()?;
    Some((ppid, comm))
}

#[cfg(target_os = "linux")]
fn signal(pids: &[u32], sig: libc::c_int) {
    for pid in pids {
        // SAFETY: kill only sends a signal; a pid that has gone returns an error, which is fine.
        unsafe {
            libc::kill(*pid as libc::pid_t, sig);
        }
    }
}

/// Exited and reaped, or exited and waiting to be reaped (a zombie holds no mapping).
#[cfg(target_os = "linux")]
fn alive(pid: u32) -> bool {
    match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
        Ok(stat) => stat.rfind(')').and_then(|i| stat.get(i + 2..i + 3)) != Some("Z"),
        Err(_) => false,
    }
}

/// Where the app was started from. Inside an AppImage the process runs in `$APPDIR/usr` and the
/// place the person started it from is `OWD`; outside, it is `current`.
pub fn launch_dir(
    vars: impl IntoIterator<Item = (OsString, OsString)>,
    current: Option<PathBuf>,
) -> Option<PathBuf> {
    let vars: Vec<_> = vars.into_iter().collect();
    if get(&vars, "APPIMAGE").is_none() {
        return current;
    }
    get(&vars, "OWD").map(PathBuf::from)
}

#[cfg(test)]
#[path = "appimage/tests.rs"]
mod tests;
