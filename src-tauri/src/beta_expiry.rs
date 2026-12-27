//! Expiry for beta builds.
//!
//! Only a build made with `ARGO_BETA_EXPIRY=1` expires; the default is off, so a release build cannot
//! inherit an expiry by accident. The date is the build time (baked in by `build.rs`) plus 180 days.
//!
//! Setting the clock back gets around it: this keeps old betas from lingering, and is not license
//! enforcement.

use serde::Serialize;

/// Length of the beta period (180 days).
#[cfg(beta_expiry)]
const BETA_VALID_SECS: u64 = 180 * 24 * 60 * 60;

/// Beta expiry state passed to the frontend.
///
/// With `enforced == false` (a build without expiry) the other fields mean nothing and the frontend
/// shows nothing.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BetaExpiry {
    /// Whether an expiry is baked in (i.e. `cfg(beta_expiry)`).
    pub enforced: bool,
    /// Whether it has expired.
    pub expired: bool,
    /// Expiry in Unix seconds; meaningful only when `enforced`.
    pub expires_at: u64,
}

// Builds without expiry have no check, so this function does not exist there (avoids dead_code).
#[cfg(beta_expiry)]
fn now_epoch() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The period actually used: `BETA_VALID_SECS` (180 days) by default.
///
/// `ARGO_BETA_EXPIRY_SECS=<seconds>` at build time overrides it, for testing only: `0` reproduces
/// "expired at once" (to check that the blocking screen appears). Never set it in a distributed build.
#[cfg(beta_expiry)]
fn valid_secs() -> u64 {
    option_env!("ARGO_BETA_EXPIRY_SECS")
        .and_then(|s| s.parse().ok())
        .unwrap_or(BETA_VALID_SECS)
}

#[cfg(beta_expiry)]
pub fn status() -> BetaExpiry {
    // build.rs sets this env only when ARGO_BETA_EXPIRY is on. If it is missing the build is
    // inconsistent, so use 0 and expire at once: safer than shipping without expiry.
    let built: u64 = env!("ARGO_BUILD_EPOCH").parse().unwrap_or(0);
    let expires_at = built.saturating_add(valid_secs());
    BetaExpiry {
        enforced: true,
        expired: now_epoch() >= expires_at,
        expires_at,
    }
}

#[cfg(not(beta_expiry))]
pub fn status() -> BetaExpiry {
    BetaExpiry {
        enforced: false,
        expired: false,
        expires_at: 0,
    }
}

/// Asked once by the frontend at startup. If expired it shows the blocking screen and creates no terminal.
#[tauri::command]
pub fn beta_expiry_status() -> BetaExpiry {
    status()
}

/// Time this binary was built (Unix seconds), used to identify the build in About.
///
/// Native build numbers differ per OS, so the build time is used: it is assigned automatically everywhere.
#[tauri::command]
pub fn app_build_epoch() -> u64 {
    env!("ARGO_BUILD_EPOCH").parse().unwrap_or(0)
}

/// The real OS version (`macOS 27.0.1` / `Ubuntu 26.04 LTS` / `Windows 10.0.26100.4652`), or `None`.
///
/// The most needed line in bug reports (`os:` in About, `aboutDiag.ts`). The User-Agent does not say:
/// WebKit freezes the macOS version at `10_15_7` and WebKitGTK does not name the distribution.
#[tauri::command]
pub fn os_version() -> Option<String> {
    native_os_version()
}

/// macOS: `kern.osproductversion` (same as `sw_vers -productVersion`).
#[cfg(target_os = "macos")]
fn native_os_version() -> Option<String> {
    let mut buf = [0u8; 64];
    let mut len = buf.len();
    // SAFETY: the name is a static NUL-terminated string, `buf` can take `len` bytes, and the value is NUL-terminated.
    let rc = unsafe {
        libc::sysctlbyname(
            c"kern.osproductversion".as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc != 0 {
        return None;
    }
    let v = std::str::from_utf8(&buf[..len]).ok()?.trim_end_matches('\0').trim();
    (!v.is_empty()).then(|| format!("macOS {v}"))
}

/// Linux: `PRETTY_NAME` from `/etc/os-release` (else `/usr/lib/os-release`).
#[cfg(target_os = "linux")]
fn native_os_version() -> Option<String> {
    ["/etc/os-release", "/usr/lib/os-release"]
        .iter()
        .find_map(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| pretty_name(&text))
}

/// Windows: `cmd /c ver` (`Microsoft Windows [Version 10.0.26100.4652]`), run without a window.
#[cfg(windows)]
fn native_os_version() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let out = std::process::Command::new("cmd")
        .args(["/c", "ver"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    windows_version(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn native_os_version() -> Option<String> {
    None
}

/// `PRETTY_NAME="Ubuntu 26.04 LTS"` in `os-release` becomes `Ubuntu 26.04 LTS`.
#[cfg_attr(not(any(target_os = "linux", test)), allow(dead_code))]
fn pretty_name(os_release: &str) -> Option<String> {
    os_release.lines().find_map(|line| {
        let v = line.strip_prefix("PRETTY_NAME=")?.trim();
        let v = v.trim_matches(|c| c == '"' || c == '\'');
        (!v.is_empty()).then(|| v.to_string())
    })
}

/// `ver` output to `Windows 10.0.26100.4652`. Localized Windows prints another word before the number,
/// so only the digits inside the brackets are used.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn windows_version(ver: &str) -> Option<String> {
    let inner = ver.split('[').nth(1)?.split(']').next()?;
    let num = inner.split_whitespace().last()?;
    num.chars()
        .all(|c| c.is_ascii_digit() || c == '.')
        .then(|| format!("Windows {num}"))
}

#[cfg(test)]
mod os_version_tests {
    use super::{pretty_name, windows_version};

    #[test]
    fn pretty_name_is_read_with_or_without_quotes() {
        let ubuntu = "NAME=\"Ubuntu\"\nVERSION_ID=\"26.04\"\nPRETTY_NAME=\"Ubuntu 26.04 LTS\"\n";
        assert_eq!(pretty_name(ubuntu).as_deref(), Some("Ubuntu 26.04 LTS"));
        assert_eq!(pretty_name("PRETTY_NAME=Arch Linux\n").as_deref(), Some("Arch Linux"));
        assert_eq!(pretty_name("NAME=Foo\n"), None);
        assert_eq!(pretty_name("PRETTY_NAME=\"\"\n"), None);
    }

    #[test]
    fn windows_ver_in_english_and_japanese() {
        assert_eq!(
            windows_version("\r\nMicrosoft Windows [Version 10.0.26100.4652]\r\n").as_deref(),
            Some("Windows 10.0.26100.4652")
        );
        assert_eq!(
            windows_version("Microsoft Windows [バージョン 10.0.26100.4652]").as_deref(),
            Some("Windows 10.0.26100.4652")
        );
        assert_eq!(windows_version("something else"), None);
    }

    /// On this machine the real value is obtained (not `None` on macOS, Linux or Windows).
    #[test]
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    fn this_machine_names_its_os() {
        let v = super::native_os_version().expect("cannot read this machine's OS version");
        assert!(v.chars().any(|c| c.is_ascii_digit()), "no version number: {v}");
    }
}
