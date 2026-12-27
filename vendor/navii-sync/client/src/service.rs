//! Starting `run` by itself at login: a launchd agent on macOS, a systemd user unit on Linux, and on
//! Windows an entry under the user's `Run` key (no administrator needed) that starts a windowless
//! watcher, which starts `run` again if it ends.
//! The binary is copied to `~/.local/bin` first, so a rebuild or `cargo clean` does not pull it away.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;

const NAME: &str = "tabula-memory-sync";
const LABEL: &str = "online.navii.tabula-memory-sync";
const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const RUN_VALUE: &str = "TabulaMemorySync";

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub enum Service {
    NotInstalled,
    Stopped,
    Running,
}

pub struct Installed {
    pub binary: PathBuf,
    /// Where its messages go, as something to type or open.
    pub log: String,
}

fn home() -> Result<PathBuf, String> {
    crate::config::user_home().ok_or_else(|| "no home directory".into())
}

fn definition() -> Result<PathBuf, String> {
    if cfg!(target_os = "macos") {
        Ok(home()?.join(format!("Library/LaunchAgents/{LABEL}.plist")))
    } else if cfg!(target_os = "linux") {
        Ok(home()?.join(format!(".config/systemd/user/{NAME}.service")))
    } else {
        Err("automatic start is only done on macOS and Linux so far".into())
    }
}

fn call(program: &str, args: &[&str]) -> Result<String, String> {
    // Without the flag, an app that has no console flashes one for every call on Windows.
    let out = hidden(program.as_ref(), args)
        .output()
        .map_err(|e| format!("{program}: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(format!(
            "{program} {}: {}",
            args.join(" "),
            String::from_utf8_lossy(&out.stderr).trim()
        ))
    }
}

/// launchd's name for this user's login session.
fn domain() -> Result<String, String> {
    Ok(format!("gui/{}", call("id", &["-u"])?.trim()))
}

fn copy_binary() -> Result<PathBuf, String> {
    let from = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = home()?.join(".local").join("bin");
    let to = dir.join(format!("{NAME}{}", std::env::consts::EXE_SUFFIX));
    if std::fs::canonicalize(&to).ok() != std::fs::canonicalize(&from).ok() {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Renamed into place: rewriting a binary that is running (or signed) breaks it.
        let tmp = dir.join(format!(".{NAME}.tmp"));
        std::fs::copy(&from, &tmp).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &to).map_err(|e| e.to_string())?;
    }
    Ok(to)
}

fn xml(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn plist(binary: &str, log: &str) -> String {
    let (binary, log) = (xml(binary), xml(log));
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>{LABEL}</string>
  <key>ProgramArguments</key><array><string>{binary}</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>{log}</string>
  <key>StandardErrorPath</key><string>{log}</string>
</dict></plist>
"#
    )
}

fn unit(binary: &str) -> String {
    // `%` is systemd's own escape character.
    let binary = binary.replace('%', "%%");
    format!(
        "[Unit]\nDescription=Tabula memory sync\n\n[Service]\nExecStart=\"{binary}\" run\nRestart=always\nRestartSec=30\n\n[Install]\nWantedBy=default.target\n"
    )
}

/// Starts `args` of this program with no console window.
fn hidden(binary: &std::path::Path, args: &[&str]) -> Command {
    let mut command = Command::new(binary);
    command.args(args);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    command
}

/// The `Run` entry's program: hands over to a watcher without a window, and leaves.
pub(crate) fn launch() -> Result<(), String> {
    let binary = std::env::current_exe().map_err(|e| e.to_string())?;
    hidden(&binary, &["service", "supervise"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(drop)
        .map_err(|e| e.to_string())
}

pub(crate) fn supervise(state_dir: &std::path::Path) -> Result<(), String> {
    let binary = std::env::current_exe().map_err(|e| e.to_string())?;
    std::fs::write(
        state_dir.join("service.pid"),
        std::process::id().to_string(),
    )
    .map_err(|e| e.to_string())?;
    loop {
        let log = std::fs::File::options()
            .create(true)
            .append(true)
            .open(state_dir.join("run.log"))
            .map_err(|e| e.to_string())?;
        let errors = log.try_clone().map_err(|e| e.to_string())?;
        // However it ends, try again after a while.
        let _ = hidden(&binary, &["run"])
            .stdout(log)
            .stderr(errors)
            .status();
        std::thread::sleep(std::time::Duration::from_secs(30));
    }
}

/// Ends the watcher and the `run` under it. Nothing running is not an error.
fn stop_windows(state_dir: &std::path::Path) {
    let Ok(pid) = std::fs::read_to_string(state_dir.join("service.pid")) else {
        return;
    };
    // The image filter: the number may belong to someone else by now.
    let image = format!("IMAGENAME eq {NAME}.exe");
    let pid_is = format!("PID eq {}", pid.trim());
    let _ = call("taskkill", &["/F", "/T", "/FI", &image, "/FI", &pid_is]);
    let _ = std::fs::remove_file(state_dir.join("service.pid"));
}

fn registered() -> bool {
    call("reg", &["query", RUN_KEY, "/v", RUN_VALUE]).is_ok()
}

fn install_windows(state_dir: PathBuf) -> Result<Installed, String> {
    // A running program cannot be replaced.
    stop_windows(&state_dir);
    let binary = copy_binary()?;
    let text = binary
        .to_str()
        .ok_or("the home directory's name is not UTF-8")?;
    let start = format!("\"{text}\" service launch");
    call(
        "reg",
        &[
            "add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", &start, "/f",
        ],
    )?;
    hidden(&binary, &["service", "launch"])
        .status()
        .map_err(|e| e.to_string())?;
    let log = state_dir.join("run.log").display().to_string();
    Ok(Installed { binary, log })
}

pub(crate) fn install(state_dir: PathBuf) -> Result<Installed, String> {
    if cfg!(windows) {
        return install_windows(state_dir);
    }
    let file = definition()?;
    let binary = copy_binary()?;
    let text = binary
        .to_str()
        .ok_or("the home directory's name is not UTF-8")?;
    std::fs::create_dir_all(file.parent().ok_or("no parent")?).map_err(|e| e.to_string())?;
    let log;
    if cfg!(target_os = "macos") {
        let path = state_dir.join("run.log");
        log = path.display().to_string();
        std::fs::write(&file, plist(text, &log)).map_err(|e| e.to_string())?;
        let domain = domain()?;
        let _ = call("launchctl", &["bootout", &format!("{domain}/{LABEL}")]);
        let file = file.to_str().ok_or("path is not UTF-8")?;
        // The one just stopped may take a moment to leave.
        let mut loaded = call("launchctl", &["bootstrap", &domain, file]);
        for _ in 0..20 {
            if loaded.is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
            loaded = call("launchctl", &["bootstrap", &domain, file]);
        }
        loaded?;
    } else {
        log = format!("journalctl --user -u {NAME}");
        std::fs::write(&file, unit(text)).map_err(|e| e.to_string())?;
        call("systemctl", &["--user", "daemon-reload"])?;
        call("systemctl", &["--user", "enable", NAME])?;
        call("systemctl", &["--user", "restart", NAME])?;
    }
    Ok(Installed { binary, log })
}

/// Stops it and forgets it. The copied binary stays.
pub(crate) fn uninstall(state_dir: &std::path::Path) -> Result<(), String> {
    if cfg!(windows) {
        stop_windows(state_dir);
        if registered() {
            call("reg", &["delete", RUN_KEY, "/v", RUN_VALUE, "/f"])?;
        }
        return Ok(());
    }
    let file = definition()?;
    if !file.exists() {
        return Ok(());
    }
    if cfg!(target_os = "macos") {
        let _ = call("launchctl", &["bootout", &format!("{}/{LABEL}", domain()?)]);
    } else {
        call("systemctl", &["--user", "disable", "--now", NAME])?;
    }
    std::fs::remove_file(file).map_err(|e| e.to_string())
}

/// `busy`: whether something holds this machine's lock (on Windows, how we know `run` is up).
pub fn state(busy: bool) -> Service {
    // The one service belongs to the usual settings; a run with its own leaves it alone.
    if std::env::var_os("TABULA_MEMORY_SYNC_HOME").is_some() {
        return Service::NotInstalled;
    }
    let installed = match cfg!(windows) {
        true => registered(),
        false => definition().is_ok_and(|file| file.exists()),
    };
    if !installed {
        return Service::NotInstalled;
    }
    let running = if cfg!(windows) {
        busy
    } else if cfg!(target_os = "macos") {
        domain()
            .and_then(|d| call("launchctl", &["print", &format!("{d}/{LABEL}")]))
            .is_ok_and(|out| out.contains("state = running"))
    } else {
        call("systemctl", &["--user", "is-active", NAME]).is_ok()
    };
    match running {
        true => Service::Running,
        false => Service::Stopped,
    }
}
