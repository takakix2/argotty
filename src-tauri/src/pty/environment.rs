//! The environment of a pane's shell.

use super::*;

/// The `PATH` for a pane: the directory of the app's executable in front of the inherited one.
///
/// The bundled command line tools (`argotty-board`) sit next to the executable and take
/// precedence. `None` (the inherited `PATH` stays) when the directory is already there or
/// `current_exe` fails.
///
/// `existing` is what the child would inherit (on AppImage, with the image's entries removed).
pub(super) fn bundled_bin_path_env(existing: &std::ffi::OsStr) -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    prepend_bin_dir(dir, existing)
}

/// The environment of a pane's shell: what to add and what to remove. Pure: the caller reads the
/// process environment.
///
/// - `host`: what undoes the AppImage's additions ([`crate::appimage::host_environment`]; empty
///   outside an AppImage)
/// - `bundled_path`: builds `PATH` with the app's directory in front ([`bundled_bin_path_env`])
///
/// On AppImage the app's directory is inside the image and is added again after the cleanup; it
/// holds only this app's files, which need no `LD_LIBRARY_PATH`.
/// Values must be UTF-8 ([`spawn_local_pty`] takes `String`); other bytes are replaced.
pub(super) fn pane_env(
    host: crate::appimage::HostEnv,
    inherited_path: &std::ffi::OsStr,
    bundled_path: impl FnOnce(&std::ffi::OsStr) -> Option<String>,
    session_id: &str,
    board: Option<&std::path::Path>,
    space: Option<&std::path::Path>,
) -> (Vec<(String, String)>, Vec<String>) {
    let path_for_child = host.value("PATH").unwrap_or(inherited_path).to_owned();
    let mut env: Vec<(String, String)> = host
        .set
        .iter()
        .filter(|(k, _)| k != "PATH")
        .map(|(k, v)| (k.clone(), v.to_string_lossy().into_owned()))
        .collect();
    match bundled_path(&path_for_child) {
        Some(path) => env.push(("PATH".to_string(), path)),
        // Even without adding the app's directory, pass the cleaned `PATH`, or the image's entries stay.
        None if host.value("PATH").is_some() => {
            env.push(("PATH".to_string(), path_for_child.to_string_lossy().into_owned()));
        }
        None => {}
    }
    // The board (`board.rs`): the marker of this pane's section and the file, so that an agent can be
    // asked to write into the section `pane:$ARGOTTY_PANE` of `$ARGOTTY_BOARD`.
    env.push(("ARGOTTY_PANE".to_string(), session_id.to_string()));
    if let Some(board) = board {
        env.push(("ARGOTTY_BOARD".to_string(), board.display().to_string()));
    }
    // The space (`~/.argo/space`): its path differs per machine, so agents are given
    // `$ARGOTTY_SPACE/…`. Passed even before the folder exists.
    if let Some(space) = space {
        env.push(("ARGOTTY_SPACE".to_string(), space.display().to_string()));
    }
    // The note for the next version is for the app, never for a shell: it is set only while an update
    // is downloading, but a pane opened in that window must not pass it on.
    let mut unset = host.unset;
    unset.push(DESKTOP_LAUNCH_CARRIED.to_string());
    (env, unset)
}

/// The `LANG` to give a pane on macOS. `None` when nothing needs to be added.
///
/// An app started from Finder or the Dock has no `LANG`, and without a locale macOS `pbcopy` reads
/// its input as Shift_JIS or another legacy encoding: copied text is garbled or empty. Like
/// Terminal.app, derive one from the OS language.
///
/// - `is_set(name)`: the variable exists and is not empty. If `LANG`, `LC_ALL` or `LC_CTYPE` is
///   set, the user's choice is left alone.
/// - `apple_locale`: `AppleLocale` (such as `ja_JP` or `en_US@rg=jpzzzz`); the part from `@` on is
///   dropped.
/// - `locale_exists(name)`: the OS has `/usr/share/locale/<name>`; otherwise `en_US.UTF-8`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // called on macOS only; tested everywhere
pub(super) fn locale_env(
    is_set: impl Fn(&str) -> bool,
    apple_locale: Option<&str>,
    locale_exists: impl Fn(&str) -> bool,
) -> Option<(String, String)> {
    if ["LANG", "LC_ALL", "LC_CTYPE"].iter().any(|k| is_set(k)) {
        return None;
    }
    const FALLBACK: &str = "en_US.UTF-8";
    let wanted = apple_locale
        .map(|l| l.split('@').next().unwrap_or("").trim())
        .filter(|l| !l.is_empty())
        .map(|l| format!("{l}.UTF-8"));
    let value = wanted
        .filter(|name| locale_exists(name))
        .unwrap_or_else(|| FALLBACK.to_string());
    Some(("LANG".to_string(), value))
}

/// The OS language (`defaults read -g AppleLocale`), asked once.
#[cfg(target_os = "macos")]
pub(super) fn apple_locale_once() -> Option<String> {
    static LOCALE: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    LOCALE
        .get_or_init(|| {
            let out = std::process::Command::new("/usr/bin/defaults")
                .args(["read", "-g", "AppleLocale"])
                .output()
                .ok()?;
            out.status.success().then_some(())?;
            let s = String::from_utf8(out.stdout).ok()?.trim().to_string();
            (!s.is_empty()).then_some(s)
        })
        .clone()
}

/// `existing` with `dir` added at the front. `None` when it is already there (leave `PATH`
/// alone).
///
/// `split_paths` / `join_paths` provide the separator of the platform (`;` on Windows). Splitting
/// on `:` there would fuse `dir` with the first entry and lose it.
pub(super) fn prepend_bin_dir(dir: &std::path::Path, existing: &std::ffi::OsStr) -> Option<String> {
    if existing.is_empty() {
        return dir.to_str().map(str::to_owned);
    }
    let mut dirs: Vec<std::path::PathBuf> = std::env::split_paths(existing).collect();
    // Already there: leave it (the caller reads `None` as "do not override `PATH`").
    if dirs.iter().any(|p| p == dir) {
        return None;
    }
    dirs.insert(0, dir.to_path_buf());
    // `join_paths` fails on an entry containing the separator. Keep the inherited `PATH` then,
    // rather than pass a broken one.
    std::env::join_paths(dirs).ok()?.into_string().ok()
}
