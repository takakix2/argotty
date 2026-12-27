//! What can be read from a pane's processes: cwd and foreground name.

use super::*;

/// `$HOME`, with the fallback of `config::home_dir` (a Windows GUI process has no `HOME`).
pub(super) fn home_dir() -> Option<std::path::PathBuf> {
    crate::config::home_dir()
}

/// A pane's cwd: that of the foreground process, else that of the shell (the order WezTerm uses).
///
/// The foreground comes first because after starting a shell inside the pane and running `cd`
/// there, that is where the user is.
pub(super) fn pane_cwd(master: &dyn MasterPty, child_pid: Option<u32>) -> Option<std::path::PathBuf> {
    #[cfg(unix)]
    let foreground = master.process_group_leader();
    #[cfg(not(unix))]
    let foreground: Option<i32> = {
        let _ = master;
        None
    };
    foreground.and_then(process_cwd).or_else(|| {
        child_pid
            .and_then(|p| i32::try_from(p).ok())
            .and_then(process_cwd)
    })
}

/// A process's cwd. On Linux, `/proc/<pid>/cwd`.
#[cfg(target_os = "linux")]
pub(super) fn process_cwd(pid: i32) -> Option<std::path::PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/cwd")).ok()
}

/// A process's cwd. On macOS, `pvi_cdir` of `proc_pidinfo(PROC_PIDVNODEPATHINFO)`.
#[cfg(target_os = "macos")]
pub(super) fn process_cwd(pid: i32) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    // SAFETY: `proc_vnodepathinfo` is a C struct of integers and arrays, so all zeroes is a valid value.
    let mut info: libc::proc_vnodepathinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
    // SAFETY: `info` is writable for `size` bytes. It is read only when the return value equals `size`.
    let written = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            std::ptr::addr_of_mut!(info).cast(),
            size,
        )
    };
    if written != size {
        return None;
    }
    // `libc` declares `[c_char; MAXPATHLEN]` as `[[c_char; 32]; 32]` (for old rustc versions).
    let bytes: Vec<u8> = info
        .pvi_cdir
        .vip_path
        .iter()
        .flatten()
        .take_while(|&&c| c != 0)
        .map(|&c| c as u8)
        .collect();
    (!bytes.is_empty()).then(|| std::path::PathBuf::from(std::ffi::OsStr::from_bytes(&bytes)))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub(super) fn process_cwd(_pid: i32) -> Option<std::path::PathBuf> {
    None
}

/// Delay between output and the check of the foreground process; bursts of output share one check.
pub(super) const FOREGROUND_CHECK_DELAY: std::time::Duration = std::time::Duration::from_millis(150);

/// The name of the PTY's foreground process (like tmux's `pane_current_command`).
///
/// The terminal title (OSC 0/2) is not enough: many programs, a nested shell among them, never set
/// it. The name is that of the process group leader, so `sh -c` without job control stays `sh`.
/// Windows has no foreground process group: `None`.
pub(super) fn foreground_name(master: &dyn MasterPty) -> Option<String> {
    #[cfg(unix)]
    {
        process_name(master.process_group_leader()?)
    }
    #[cfg(not(unix))]
    {
        let _ = master;
        None
    }
}

/// A process's name. On Linux, `/proc/<pid>/comm` (truncated to 15 bytes).
#[cfg(target_os = "linux")]
pub(super) fn process_name(pid: i32) -> Option<String> {
    let comm = std::fs::read_to_string(format!("/proc/{pid}/comm")).ok()?;
    let name = comm.trim_end_matches('\n');
    (!name.is_empty()).then(|| name.to_string())
}

/// A process's name. On macOS, `proc_name` (the name of the executable).
#[cfg(target_os = "macos")]
pub(super) fn process_name(pid: i32) -> Option<String> {
    let mut buf = [0u8; 256];
    // SAFETY: `buf` is writable for `buf.len()` bytes. `proc_name` returns the number of bytes written.
    let n = unsafe { libc::proc_name(pid, buf.as_mut_ptr().cast(), buf.len() as u32) };
    let len = usize::try_from(n).ok().filter(|&n| n > 0)?;
    String::from_utf8(buf[..len].to_vec()).ok()
}

#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
pub(super) fn process_name(_pid: i32) -> Option<String> {
    None
}
