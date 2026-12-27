use super::{
    default_shell_for, inherit_dir, launch_command_for, parent_is_desktop_shell, path_between_marks,
    prepend_bin_dir, sh_single_quote, start_dir_for, StartIn, LOGIN_PATH_MARK,
};
#[cfg(unix)]
use super::{find_in_path, resolve_shell_program, shell_is_launchable};

/// `LANG` is added from the OS language only when no locale is set; unknown names become `en_US.UTF-8`.
#[test]
fn locale_env_fills_lang_only_when_nothing_is_set() {
    use super::locale_env;
    let none = |_: &str| false;
    let all = |_: &str| true;
    let lang = |v: &str| Some(("LANG".to_string(), v.to_string()));

    // Nothing set: the OS language.
    assert_eq!(locale_env(none, Some("ja_JP"), all), lang("ja_JP.UTF-8"));
    // The region override (`@rg=…`) is dropped.
    assert_eq!(locale_env(none, Some("en_US@rg=jpzzzz"), all), lang("en_US.UTF-8"));
    // A locale the OS lacks, or an unreadable language: en_US.UTF-8.
    assert_eq!(locale_env(none, Some("en_JP"), |_| false), lang("en_US.UTF-8"));
    assert_eq!(locale_env(none, None, all), lang("en_US.UTF-8"));
    assert_eq!(locale_env(none, Some(""), all), lang("en_US.UTF-8"));
    // Any of the three set by the user: leave it alone.
    for k in ["LANG", "LC_ALL", "LC_CTYPE"] {
        assert_eq!(locale_env(|n| n == k, Some("ja_JP"), all), None, "{k}");
    }
    // Other `LC_*` variables do not count.
    assert_eq!(locale_env(|n| n == "LC_TIME", Some("ja_JP"), all), lang("ja_JP.UTF-8"));
}

/// Without a locale `pbcopy` reads UTF-8 as Shift_JIS; with `LANG` the text arrives intact.
/// Overwrites the real clipboard, so it is ignored by default (`cargo test -- --ignored pbcopy`).
#[cfg(target_os = "macos")]
#[test]
#[ignore]
fn pbcopy_misreads_utf8_without_a_locale() {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let roundtrip = |lang: Option<&str>| -> String {
        let mut c = Command::new("/usr/bin/pbcopy");
        c.env_remove("LANG").env_remove("LC_ALL").env_remove("LC_CTYPE");
        if let Some(l) = lang {
            c.env("LANG", l);
        }
        let mut child = c.stdin(Stdio::piped()).spawn().expect("pbcopy");
        child.stdin.take().unwrap().write_all("あ".as_bytes()).unwrap();
        child.wait().unwrap();
        let out = Command::new("/usr/bin/pbpaste").env("LANG", "en_US.UTF-8").output().unwrap();
        String::from_utf8_lossy(&out.stdout).into_owned()
    };
    assert_eq!(roundtrip(None), "", "without a locale pbcopy reads it as Shift_JIS (the bug)");
    assert_eq!(roundtrip(Some("ja_JP.UTF-8")), "あ");
}

/// The foreground process is named through the PTY. As a control, a shell that does not `exec`
/// stays at the head of its group, so it is the foreground and `sleep` is not.
///
/// `/bin/sleep` is spelled out (`PATH` may offer `gsleep`), `; :` keeps the shell from replacing
/// itself, and the shell's name is read rather than assumed (`sh` and `bash` differ by system).
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn the_foreground_process_is_the_group_leader_in_the_pty() {
    let name_of = |script: &str| {
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let super::LocalPty {
            master,
            reader,
            writer,
            mut child,
        } = super::spawn_local_pty("/bin/sh", &["-c", script], None, &[], &[], 80, 24)
            .expect("spawn");
        drop(_serial);
        // Wait for the `exec` (up to 2 s).
        let mut seen = None;
        for _ in 0..40 {
            seen = super::foreground_name(master.as_ref());
            if seen.as_deref() == Some("sleep") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        // The name of the started shell itself (after an `exec`, of what replaced it).
        let shell = child
            .process_id()
            .and_then(|p| i32::try_from(p).ok())
            .and_then(super::process_name);
        let _ = child.kill();
        let _ = child.wait();
        drop((reader, writer, master));
        (seen, shell)
    };
    let (seen, _) = name_of("exec /bin/sleep 5");
    assert_eq!(seen.as_deref(), Some("sleep"));
    // Control: without `exec` the shell stays in front.
    let (seen, shell) = name_of("/bin/sleep 5; :");
    assert!(shell.is_some(), "cannot read the shell's own name");
    assert_eq!(seen, shell, "the shell itself is not first in the foreground");
    assert_ne!(
        seen.as_deref(),
        Some("sleep"),
        "sleep is first although the shell did not exec"
    );
}
use std::path::{Path, PathBuf};

/// Builds `existing` with the platform's separator, so that the tests claim the same on every OS.
fn path_of(parts: &[&str]) -> std::ffi::OsString {
    std::env::join_paths(parts.iter().map(Path::new)).expect("join_paths")
}

fn entries(v: &str) -> Vec<PathBuf> {
    std::env::split_paths(v).collect()
}

/// Positive control: the bundled directory lands at the front.
/// Without it, the test below would also pass for code that does nothing.
#[test]
fn the_bundled_dir_lands_at_the_front() {
    let existing = path_of(&["/usr/bin", "/bin"]);
    let got = prepend_bin_dir(Path::new("/opt/app"), &existing).expect("should join");
    assert_eq!(entries(&got).first(), Some(&PathBuf::from("/opt/app")));
}

/// No entry that was on the `PATH` is lost (on Windows, splitting on `:` would lose the first one).
#[test]
fn nothing_that_was_on_the_path_is_lost() {
    let before = ["/usr/bin", "/bin", "/sbin"];
    let existing = path_of(&before);
    let got = prepend_bin_dir(Path::new("/opt/app"), &existing).expect("should join");
    let after = entries(&got);
    for p in before {
        assert!(
            after.contains(&PathBuf::from(p)),
            "{p} disappeared from PATH: {got:?}"
        );
    }
    assert_eq!(after.len(), before.len() + 1, "entries were added or lost: {got:?}");
}

/// A directory that is already there is left alone (`None`).
#[test]
fn a_dir_that_is_already_there_is_left_alone() {
    let existing = path_of(&["/opt/app", "/usr/bin"]);
    assert!(prepend_bin_dir(Path::new("/opt/app"), &existing).is_none());
}

/// An empty `PATH` becomes just the bundled directory.
#[test]
fn an_empty_path_becomes_just_the_bundled_dir() {
    let got =
        prepend_bin_dir(Path::new("/opt/app"), std::ffi::OsStr::new("")).expect("should join");
    assert_eq!(got, "/opt/app");
}

// ─── Starting the shell ─────────────────────────────────────────────────────

#[test]
fn the_default_shell_follows_the_face() {
    assert_eq!(
        default_shell_for(true, Some("/usr/bin/zsh")),
        "/usr/bin/zsh"
    );
    assert_eq!(default_shell_for(true, Some("")), "/bin/bash");
    assert_eq!(default_shell_for(true, None), "/bin/bash");
    // Windows ignores `$SHELL` (`CreateProcessW` cannot resolve git-bash's `/bin/bash.exe`).
    assert_eq!(
        default_shell_for(false, Some("/bin/bash.exe")),
        "powershell.exe"
    );
}

/// macOS goes through `login -flp`, the other platforms do not; without a user name it is `-l`.
#[test]
fn only_macos_goes_through_login() {
    let (prog, args) = launch_command_for("/bin/zsh", true, Some("u"));
    assert_eq!(prog, "/usr/bin/login");
    assert_eq!(
        args,
        [
            "-flp",
            "u",
            "/bin/bash",
            "--noprofile",
            "--norc",
            "-c",
            "exec -l '/bin/zsh'"
        ]
    );

    assert_eq!(
        launch_command_for("/bin/zsh", false, Some("u")),
        ("/bin/zsh".to_string(), vec![])
    );
    assert_eq!(
        launch_command_for("/bin/zsh", true, None),
        ("/bin/zsh".to_string(), vec!["-l".to_string()])
    );
    assert_eq!(
        launch_command_for("/bin/zsh", true, Some("")),
        ("/bin/zsh".to_string(), vec!["-l".to_string()])
    );
}

#[test]
fn a_single_quote_survives_the_quoting() {
    assert_eq!(sh_single_quote("/a b/c"), "'/a b/c'");
    assert_eq!(sh_single_quote("/it's"), r"'/it'\''s'");
}

/// Runs what follows `login` (`bash … -c "exec -l '<shell>'"`) on a real PTY: argv0 gets the `-`,
/// and a path with spaces and `'` arrives as one word.
///
/// The probe is a symlink to `bash` whose `.bash_profile` prints `$0`; that file is read by login
/// shells only. A `#!/bin/sh` script would not do: the kernel restarts it as `/bin/sh <path>`.
/// `login` itself is not run, as it records a login.
#[cfg(unix)]
#[test]
fn exec_l_starts_the_shell_as_a_login_shell_whatever_its_path() {
    let dir = tempfile::tempdir().expect("tempdir");
    let odd = dir.path().join("a dir with 'quote'");
    std::fs::create_dir(&odd).expect("mkdir");
    let shell = odd.join("probe-shell");
    std::os::unix::fs::symlink("/bin/bash", &shell).expect("symlink");
    let shell = shell.to_str().expect("utf8");
    let home = tempfile::tempdir().expect("tempdir");
    std::fs::write(
        home.path().join(".bash_profile"),
        "printf '<<%s>>' \"$0\"; exit 0\n",
    )
    .expect("write profile");
    let env = [
        ("HOME".to_string(), home.path().display().to_string()),
        (
            "BASH_SILENCE_DEPRECATION_WARNING".to_string(),
            "1".to_string(),
        ),
    ];

    let (_, args) = launch_command_for(shell, true, Some("u"));
    // What follows `login -flp u`: `/bin/bash --noprofile --norc -c "exec -l '…'"`.
    let after_login: Vec<&str> = args.iter().skip(2).map(String::as_str).collect();
    let (chunks, ok) =
        run_program_in_pty_with_env(after_login[0], &after_login[1..], None, &env, &[], 4096);
    assert!(ok, "exec -l failed: {after_login:?}");
    let out = String::from_utf8_lossy(&chunks.concat()).into_owned();
    assert!(
        out.contains(&format!("<<-{shell}>>")),
        "not started as a login shell: {out:?}"
    );
}

/// A missing shell is refused before starting (`login` would start and the pane close at once).
#[cfg(unix)]
#[test]
fn a_missing_shell_is_refused_before_login_can_hide_it() {
    let app = tempfile::tempdir().expect("tempdir");
    let hsh = put_file(app.path(), "hsh", "", 0o755);
    put_file(app.path(), "plain", "", 0o644);
    let app_path = path_of_dirs(&[app.path()]);

    assert!(shell_is_launchable("hsh", &app_path));
    assert!(shell_is_launchable(hsh.to_str().expect("utf8"), &app_path));
    assert!(!shell_is_launchable("nosuch-shell", &app_path));
    assert!(!shell_is_launchable("plain", &app_path));
    assert!(!shell_is_launchable("/nonexistent/zsh", &app_path));
}

// ─── Where a pane opens ─────────────────────────────────────────────────────

fn p(s: &str) -> Option<PathBuf> {
    Some(PathBuf::from(s))
}

/// Only explorer counts as the desktop shell; shells, unknown names and the empty name do not.
#[test]
fn only_explorer_counts_as_the_desktop_shell_on_windows() {
    for yes in ["explorer.exe", "Explorer.EXE", "EXPLORER.exe"] {
        assert!(parent_is_desktop_shell(yes), "{yes}");
    }
    for no in [
        "cmd.exe",
        "powershell.exe",
        "pwsh.exe",
        "bash.exe",
        "hsh.exe",
        "",
        "explorer",
    ] {
        assert!(!parent_is_desktop_shell(no), "{no:?} was read as the desktop");
    }
}

/// After an update the parent is the installer, so what the replaced version carried over decides;
/// without it, the start counts as one from a shell.
#[test]
fn a_desktop_launch_survives_an_update_only_when_it_was_carried() {
    assert!(super::desktop_launch(true, false), "started by explorer");
    assert!(super::desktop_launch(false, true), "the installer is the parent, the old copy said desktop");
    assert!(!super::desktop_launch(false, false), "started from a shell, updated: stays where it was started");
}

/// ToolHelp finds the parent's name (that of the test runner).
#[cfg(windows)]
#[test]
fn the_parent_process_has_a_name_on_windows() {
    let name = super::parent_process_name().expect("cannot read the parent's name");
    assert!(name.to_ascii_lowercase().ends_with(".exe"), "{name:?}");
    assert!(
        !parent_is_desktop_shell(&name),
        "the test's parent was reported as explorer: {name:?}"
    );
}

/// The first pane opens where the app was started, or at `$HOME` when the desktop shell started it.
#[test]
fn the_first_pane_starts_where_launched_unless_the_desktop_shell_launched_the_app() {
    let launch = StartIn::Launch;
    assert_eq!(
        start_dir_for(&launch, false, p("/work"), p("/home/u"), None),
        p("/work")
    );
    assert_eq!(
        start_dir_for(&launch, true, p("/"), p("/home/u"), None),
        p("/home/u")
    );
    // With only one of the two, that one.
    assert_eq!(
        start_dir_for(&launch, false, None, p("/home/u"), None),
        p("/home/u")
    );
    assert_eq!(start_dir_for(&launch, true, p("/"), None, None), p("/"));
}

/// New tabs and splits follow the setting; `Inherit` without a source falls back to `$HOME`, and
/// `Home` ignores the launch directory.
#[test]
fn home_and_inherit_do_what_the_setting_says() {
    let home = StartIn::Home;
    assert_eq!(
        start_dir_for(&home, false, p("/work"), p("/home/u"), p("/deep")),
        p("/home/u")
    );

    let inherit = StartIn::Inherit {
        session_id: "t1".into(),
        reported_cwd: None,
    };
    assert_eq!(
        start_dir_for(&inherit, false, p("/work"), p("/home/u"), p("/deep")),
        p("/deep")
    );
    assert_eq!(
        start_dir_for(&inherit, false, p("/work"), p("/home/u"), None),
        p("/home/u")
    );
}

/// Reads the shape the frontend sends (`src/paneStartDir.ts`); a different spelling fails `pty_open`.
#[test]
fn start_in_reads_the_shape_the_frontend_sends() {
    let read = |json: &str| serde_json::from_str::<StartIn>(json).expect(json);
    assert_eq!(read(r#"{"kind":"launch"}"#), StartIn::Launch);
    assert_eq!(read(r#"{"kind":"home"}"#), StartIn::Home);
    assert_eq!(
        read(r#"{"kind":"inherit","sessionId":"t1"}"#),
        StartIn::Inherit {
            session_id: "t1".into(),
            reported_cwd: None,
        }
    );
    assert_eq!(
        read(r#"{"kind":"inherit","sessionId":"t1","reportedCwd":"C:\\work"}"#),
        StartIn::Inherit {
            session_id: "t1".into(),
            reported_cwd: Some(r"C:\work".into()),
        }
    );
    assert!(
        serde_json::from_str::<StartIn>(r#"{"kind":"inherit","session_id":"t1"}"#).is_err()
    );
}

/// The process wins; the reported directory is used only without it, and only when it is an absolute
/// path to an existing directory. Positive control: such a path is taken.
#[test]
fn a_new_pane_inherits_the_process_cwd_else_the_reported_one_if_it_is_a_real_directory() {
    let real = std::env::temp_dir().canonicalize().expect("temp dir");
    let real_str = real.to_str().expect("utf-8 temp dir");

    assert_eq!(inherit_dir(None, Some(real_str)), Some(real.clone()));
    assert_eq!(
        inherit_dir(Some("/from/process".into()), Some(real_str)),
        Some("/from/process".into()),
        "the process is the better source and must win"
    );

    let missing = real.join("argotty-no-such-dir-7f3a");
    assert!(!missing.exists(), "the sample assumes this does not exist");
    assert_eq!(inherit_dir(None, missing.to_str()), None);
    assert_eq!(inherit_dir(None, Some("relative/dir")), None);
    assert_eq!(inherit_dir(None, Some(&format!("{real_str}\n"))), None);
    assert_eq!(inherit_dir(None, Some("")), None);
    assert_eq!(inherit_dir(None, None), None);
}

/// Reads a real pane's cwd after the shell's `cd`. Control: without `cd` it stays elsewhere.
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn a_panes_cwd_is_where_its_shell_went() {
    let dir = tempfile::tempdir().expect("tempdir");
    let want = std::fs::canonicalize(dir.path()).expect("canonicalize");
    let cwd_of = |script: String| {
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let super::LocalPty {
            master,
            reader,
            writer,
            mut child,
        } = super::spawn_local_pty("/bin/sh", &["-c", &script], None, &[], &[], 80, 24)
            .expect("spawn");
        drop(_serial);
        // Wait for `cd` and `exec` (up to 2 s).
        let mut seen = None;
        for _ in 0..40 {
            seen = super::pane_cwd(master.as_ref(), child.process_id());
            if seen.as_deref() == Some(want.as_path()) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let _ = child.kill();
        let _ = child.wait();
        drop((reader, writer, master));
        seen
    };
    assert_eq!(
        cwd_of(format!("cd '{}' && exec /bin/sleep 5", want.display())),
        Some(want.clone())
    );
    let stayed = cwd_of("exec /bin/sleep 5".to_string());
    assert!(stayed.is_some(), "cannot read the cwd of a pane that did not cd");
    assert_ne!(stayed, Some(want));
}

// ─── Resolving the shell name ───────────────────────────────────────────────

/// Puts `dir/name` with `mode`.
#[cfg(unix)]
fn put_file(dir: &Path, name: &str, body: &str, mode: u32) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join(name);
    std::fs::write(&path, body).expect("write");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).expect("chmod");
    path
}

#[cfg(unix)]
fn path_of_dirs(dirs: &[&Path]) -> std::ffi::OsString {
    std::env::join_paths(dirs).expect("join_paths")
}

/// Only executable files are found, not a plain file or a directory of the same name.
#[cfg(unix)]
#[test]
fn only_an_executable_file_is_found_on_the_path() {
    let runnable = tempfile::tempdir().expect("tempdir");
    let plain = tempfile::tempdir().expect("tempdir");
    let as_dir = tempfile::tempdir().expect("tempdir");
    let want = put_file(runnable.path(), "hsh", "", 0o755);
    put_file(plain.path(), "hsh", "", 0o644);
    std::fs::create_dir(as_dir.path().join("hsh")).expect("mkdir");

    assert_eq!(
        find_in_path("hsh", &path_of_dirs(&[runnable.path()])),
        Some(want.clone())
    );
    assert_eq!(find_in_path("hsh", &path_of_dirs(&[plain.path()])), None);
    assert_eq!(find_in_path("hsh", &path_of_dirs(&[as_dir.path()])), None);
    // A later entry is still found after earlier ones that do not qualify.
    assert_eq!(
        find_in_path(
            "hsh",
            &path_of_dirs(&[plain.path(), as_dir.path(), runnable.path()])
        ),
        Some(want)
    );
}

/// A name missing from the app's `PATH` is resolved through the login `PATH`, on macOS only.
#[cfg(unix)]
#[test]
fn a_name_missing_from_the_app_path_comes_from_the_login_path_on_macos() {
    let app = tempfile::tempdir().expect("tempdir");
    let login = tempfile::tempdir().expect("tempdir");
    let want = put_file(login.path(), "hsh", "", 0o755);
    let app_path = path_of_dirs(&[app.path()]);
    let login_path = path_of_dirs(&[login.path()]);

    let asked = std::cell::Cell::new(0);
    let ask = || {
        asked.set(asked.get() + 1);
        Some(login_path.clone())
    };
    assert_eq!(
        resolve_shell_program("hsh", true, &app_path, ask),
        want.display().to_string()
    );
    assert_eq!(asked.get(), 1);

    assert_eq!(resolve_shell_program("hsh", false, &app_path, ask), "hsh");
    assert_eq!(asked.get(), 1, "asked on a platform other than macOS");
}

/// The login shell is not asked for a path or a name on the app's `PATH`; a name found nowhere stays
/// as it is.
#[cfg(unix)]
#[test]
fn the_login_shell_is_asked_only_when_it_can_help() {
    let app = tempfile::tempdir().expect("tempdir");
    put_file(app.path(), "hsh", "", 0o755);
    let app_path = path_of_dirs(&[app.path()]);
    let never =
        || -> Option<std::ffi::OsString> { panic!("asked although there was no need") };

    assert_eq!(resolve_shell_program("hsh", true, &app_path, never), "hsh");
    assert_eq!(
        resolve_shell_program("/bin/zsh", true, &app_path, never),
        "/bin/zsh"
    );
    assert_eq!(
        resolve_shell_program("./bin/fish", true, &app_path, never),
        "./bin/fish"
    );

    assert_eq!(
        resolve_shell_program("nosuch-shell", true, &app_path, || None),
        "nosuch-shell"
    );
    assert_eq!(
        resolve_shell_program("nosuch-shell", true, &app_path, || Some(app_path.clone())),
        "nosuch-shell"
    );
}

/// Only what is between the marks is read; without the closing mark, or when empty, nothing.
#[test]
fn the_path_is_read_only_between_the_marks() {
    let m = LOGIN_PATH_MARK;
    assert_eq!(
        path_between_marks(&format!("Last login: …\nnvm noise\n{m}\n/a:/b\n{m}\n")),
        Some("/a:/b")
    );
    assert_eq!(
        path_between_marks(&format!("{m}\r\n/a:/b\r\n{m}\r\n")),
        Some("/a:/b")
    );
    assert_eq!(path_between_marks(&format!("{m}\n/a:/b\n")), None);
    assert_eq!(path_between_marks(&format!("{m}\n\n{m}\n")), None);
    assert_eq!(path_between_marks("/a:/b\n"), None);
}

/// Through a real process: the shell is started with `-l -i -c` (the fake one exits 9 otherwise)
/// and the `PATH` is read past the startup noise.
#[cfg(unix)]
#[test]
fn a_login_shell_is_asked_with_login_and_interactive_flags() {
    let dir = tempfile::tempdir().expect("tempdir");
    let shell = put_file(
        dir.path(),
        "fake-shell",
        "#!/bin/sh\n\
             echo 'rc noise'\n\
             [ \"$1 $2 $3\" = '-l -i -c' ] || exit 9\n\
             exec env PATH=/fake/login/bin:/usr/bin:/bin /bin/sh -c \"$4\"\n",
        0o755,
    );
    let _serial = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let got = super::ask_login_shell_for_path(
        shell.to_str().expect("utf8"),
        std::time::Duration::from_secs(10),
    );
    assert_eq!(
        got.as_deref(),
        Some(std::ffi::OsStr::new("/fake/login/bin:/usr/bin:/bin"))
    );
}

/// A startup file that hangs is given up on.
#[cfg(unix)]
#[test]
fn a_login_shell_that_hangs_is_given_up_on() {
    let dir = tempfile::tempdir().expect("tempdir");
    let shell = put_file(
        dir.path(),
        "slow-shell",
        "#!/bin/sh\nexec sleep 30\n",
        0o755,
    );
    let _serial = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let started = std::time::Instant::now();
    let got = super::ask_login_shell_for_path(
        shell.to_str().expect("utf8"),
        std::time::Duration::from_millis(300),
    );
    assert_eq!(got, None);
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "waited instead of giving up"
    );
}

/// Runs `/bin/sh -c script` on a real PTY and reads all output, `chunk` bytes at a time.
/// The wait has a deadline so that a reader that never closes cannot hang the tests.
#[cfg(unix)]
fn run_in_pty(script: &str, cwd: Option<&str>, chunk: usize) -> (Vec<Vec<u8>>, bool) {
    run_program_in_pty("/bin/sh", &["-c", script], cwd, chunk)
}

/// [`run_in_pty`] with a choice of program and arguments.
#[cfg(unix)]
fn run_program_in_pty(
    program: &str,
    args: &[&str],
    cwd: Option<&str>,
    chunk: usize,
) -> (Vec<Vec<u8>>, bool) {
    run_program_in_pty_with_env(program, args, cwd, &[], &[], chunk)
}

/// [`run_program_in_pty`] with environment variables for the child.
#[cfg(unix)]
fn run_program_in_pty_with_env(
    program: &str,
    args: &[&str],
    cwd: Option<&str>,
    env: &[(String, String)],
    unset: &[String],
    chunk: usize,
) -> (Vec<Vec<u8>>, bool) {
    use std::io::Read;
    // Spawning reads the environment (`CommandBuilder` copies it), and a concurrent `set_var` in
    // another test makes it fail with `No such file or directory`. Hold the lock until the child runs.
    let _serial = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let super::LocalPty {
        master,
        mut reader,
        writer,
        mut child,
    } = super::spawn_local_pty(program, args, cwd, env, unset, 80, 24).expect("spawn");
    let (tx, rx) = std::sync::mpsc::channel();
    let reading = std::thread::spawn(move || {
        let mut chunks = Vec::new();
        let mut buf = vec![0u8; chunk];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => chunks.push(buf[..n].to_vec()),
            }
        }
        let _ = tx.send(chunks);
    });
    let chunks = rx
        .recv_timeout(std::time::Duration::from_secs(10))
        .expect("the PTY output did not close within 10 seconds");
    let _ = reading.join();
    let ok = child.wait().expect("wait").success();
    drop(writer);
    drop(master);
    (chunks, ok)
}

/// Japanese text survives a PTY read one byte at a time.
#[cfg(unix)]
#[test]
fn japanese_survives_a_pty_read_split_into_single_bytes() {
    let (chunks, ok) = run_in_pty("printf '%s' 'こんにちは世界'", None, 1);
    assert!(ok, "printf failed");
    // Control: decoding each chunk on its own breaks the text, so it really arrives split.
    let naive: String = chunks
        .iter()
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect();
    assert!(
        naive.contains('\u{FFFD}'),
        "the output did not arrive split (the test measures nothing): {naive:?}"
    );
    // The same component as `run_io_loop`.
    let mut carry = crate::terminal_io::Utf8Carry::default();
    let got: String = chunks
        .iter()
        .map(|c| String::from_utf8_lossy(&carry.feed(c)).into_owned())
        .collect();
    assert!(!carry.take_leftover(), "bytes were left over");
    assert!(!got.contains('\u{FFFD}'), "garbled: {got:?}");
    assert!(got.contains("こんにちは世界"), "did not arrive: {got:?}");
}

/// The child starts with `TERM=xterm-256color` in the requested directory.
#[cfg(unix)]
#[test]
fn the_child_gets_term_and_the_cwd_it_was_asked_for() {
    let dir = tempfile::tempdir().expect("tempdir");
    let canon = std::fs::canonicalize(dir.path()).expect("canonicalize");
    let (chunks, ok) = run_in_pty(
        "printf '%s|%s' \"$TERM\" \"$(pwd -P)\"",
        canon.to_str(),
        4096,
    );
    assert!(ok);
    let out = String::from_utf8(chunks.concat()).expect("utf8");
    assert_eq!(out, format!("xterm-256color|{}", canon.display()));
}

/// The child sees `TERM_PROGRAM=argotty` and the version, whatever the parent terminal had set.
#[cfg(unix)]
#[test]
fn the_child_is_told_it_runs_in_argotty() {
    let (chunks, ok) = run_in_pty("printf '%s|%s' \"$TERM_PROGRAM\" \"$TERM_PROGRAM_VERSION\"", None, 4096);
    assert!(ok);
    let out = String::from_utf8(chunks.concat()).expect("utf8");
    assert_eq!(out, format!("argotty|{}", env!("CARGO_PKG_VERSION")));
}

/// A variable listed for removal does not reach the child. Control: otherwise it is inherited.
#[cfg(unix)]
#[test]
fn a_variable_asked_to_be_unset_does_not_reach_the_shell() {
    let script = ["-c", "printf '[%s]' \"${HOME-unset}\""];
    let (chunks, ok) = run_program_in_pty_with_env("/bin/sh", &script, None, &[], &["HOME".to_string()], 4096);
    assert!(ok);
    assert_eq!(String::from_utf8(chunks.concat()).expect("utf8"), "[unset]");
    let (chunks, ok) = run_program_in_pty_with_env("/bin/sh", &script, None, &[], &[], 4096);
    assert!(ok);
    assert_ne!(String::from_utf8(chunks.concat()).expect("utf8"), "[unset]", "HOME is not inherited at all");
}

/// Inside an AppImage the app's directory goes in front of the cleaned `PATH`, and image-only
/// variables are removed. `PATH` is written with `:` (AppImage is Linux only).
#[cfg(unix)]
#[test]
fn inside_an_appimage_the_pane_gets_the_thinned_path_with_the_app_dir_first() {
    let mount = "/tmp/.mount_ArgottX";
    let host = crate::appimage::host_environment([
        ("APPIMAGE".into(), "/a.AppImage".into()),
        ("APPDIR".into(), mount.into()),
        ("PATH".into(), format!("{mount}/usr/bin:/usr/bin").into()),
        ("LD_LIBRARY_PATH".into(), format!("{mount}/usr/lib").into()),
    ]);
    let bundled = |existing: &std::ffi::OsStr| super::prepend_bin_dir(std::path::Path::new("/tmp/.mount_ArgottX/usr/bin"), existing);
    let (env, unset) = super::pane_env(host, std::ffi::OsStr::new("ignored"), bundled, "shell-1", None, None);
    let get = |k: &str| env.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
    assert_eq!(get("PATH"), Some("/tmp/.mount_ArgottX/usr/bin:/usr/bin"));
    assert_eq!(get("ARGOTTY_PANE"), Some("shell-1"));
    assert!(unset.contains(&"LD_LIBRARY_PATH".to_string()));
    assert!(unset.contains(&"APPDIR".to_string()));
}

/// Outside an AppImage: the app's directory in front of the inherited `PATH`, nothing removed.
#[test]
fn outside_an_appimage_the_pane_env_is_what_it_was() {
    let host = crate::appimage::host_environment([]);
    let (env, unset) = super::pane_env(
        host,
        std::ffi::OsStr::new("/usr/bin"),
        |existing| super::prepend_bin_dir(std::path::Path::new("/opt/argotty"), existing),
        "shell-2",
        Some(std::path::Path::new("/home/u/.argo/BOARD.md")),
        Some(std::path::Path::new("/home/u/.argo/space")),
    );
    let path = path_of(&["/opt/argotty", "/usr/bin"]).into_string().expect("utf8");
    assert_eq!(
        env,
        [
            ("PATH".to_string(), path),
            ("ARGOTTY_PANE".to_string(), "shell-2".to_string()),
            ("ARGOTTY_BOARD".to_string(), "/home/u/.argo/BOARD.md".to_string()),
            ("ARGOTTY_SPACE".to_string(), "/home/u/.argo/space".to_string()),
        ]
    );
    assert_eq!(unset, [super::DESKTOP_LAUNCH_CARRIED.to_string()]);
}

/// The cleaned `PATH` is passed even when the app's directory is not added.
#[cfg(unix)]
#[test]
fn the_thinned_path_is_passed_even_when_the_app_dir_is_not_added() {
    let host = crate::appimage::host_environment([
        ("APPIMAGE".into(), "/a.AppImage".into()),
        ("APPDIR".into(), "/tmp/.mount_Y".into()),
        ("PATH".into(), "/tmp/.mount_Y/usr/bin:/usr/bin".into()),
    ]);
    let (env, _) = super::pane_env(host, std::ffi::OsStr::new("ignored"), |_| None, "shell-3", None, None);
    assert_eq!(env[0], ("PATH".to_string(), "/usr/bin".to_string()));
}

/// `graceful` in `pty-exited` comes from the child's exit status.
#[cfg(unix)]
#[test]
fn the_exit_status_is_what_the_child_returned() {
    assert!(run_in_pty("exit 0", None, 4096).1);
    assert!(
        !run_in_pty("exit 3", None, 4096).1,
        "a failed child was read as success"
    );
}

/// A shell killed from outside reports the signal; one that exits reports none.
/// Linux only: macOS starts the shell through `login`, which hides how it ended.
#[cfg(target_os = "linux")]
#[test]
fn a_shell_ended_by_a_signal_says_which() {
    let ended = |script: &str| {
        let pty = {
            let _serial = crate::TEST_ENV_LOCK
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            super::spawn_local_pty("sh", &["-c", script], None, &[], &[], 80, 24).expect("spawn")
        };
        let super::LocalPty { mut child, .. } = pty;
        child.wait().expect("wait")
    };
    assert_eq!(ended("kill -KILL $$").signal(), Some("Killed"));
    assert_eq!(ended("exit 3").signal(), None);
}

/// The premise for ConPTY: when the child exits, the reader gets no EOF until the master is
/// closed. ConPTY asks for the cursor position (`ESC[6n`) at startup and waits for the answer
/// before running the child, so the test answers as a terminal would.
#[cfg(windows)]
#[test]
fn conpty_gives_no_eof_when_the_child_exits_only_when_the_master_closes() {
    use std::io::{Read as _, Write as _};
    let pty = {
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        super::spawn_local_pty("cmd.exe", &["/c", "echo pre& exit 0"], None, &[], &[], 80, 24)
            .expect("spawn")
    };
    let super::LocalPty {
        master,
        mut reader,
        mut writer,
        mut child,
    } = pty;
    let (tx, rx) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    let _ = tx.send(Err("EOF".into()));
                    break;
                }
                Err(e) => {
                    let _ = tx.send(Err(format!("err {e}")));
                    break;
                }
                Ok(n) => {
                    let _ = tx.send(Ok(buf[..n].to_vec()));
                }
            }
        }
    });
    // Play the terminal: answer `ESC[6n` with `ESC[1;1R`, as xterm.js does.
    let t0 = std::time::Instant::now();
    let mut got = Vec::new();
    let mut end = None;
    let status = loop {
        match rx.recv_timeout(std::time::Duration::from_millis(200)) {
            Ok(Ok(b)) => {
                if b.windows(3).any(|w| w == b"[6n") {
                    writer.write_all(b"[1;1R").expect("answer DSR");
                    writer.flush().expect("flush");
                }
                got.extend(b);
            }
            Ok(Err(e)) => {
                end = Some(e);
            }
            Err(_) => {}
        }
        if let Ok(Some(st)) = child.try_wait() {
            break st;
        }
        assert!(
            t0.elapsed() < std::time::Duration::from_secs(12),
            "the child did not exit"
        );
    };
    assert!(status.success(), "exit 0 but {status:?}");
    // The child is dead and there is still no EOF.
    let more = rx.recv_timeout(std::time::Duration::from_millis(500));
    let eof_before = matches!(&more, Ok(Err(_))) || end.is_some();
    if let Ok(Ok(b)) = more {
        got.extend(b);
    }
    let text = String::from_utf8_lossy(&got).into_owned();
    assert!(text.contains("pre"), "the child's output did not arrive: {text:?}");
    assert!(!eof_before, "EOF came as soon as the child exited: the premise changed (the loop fix may no longer be needed)");
    drop(writer);
    drop(master);
    // Only closing the master ends the reader. conhost may first emit mode resets
    // (`ESC[?9001l ESC[?1004l`), so read until EOF within the deadline.
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let mut trailing = Vec::new();
    let end = loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match rx.recv_timeout(left) {
            Ok(Ok(b)) => trailing.extend(b),
            Ok(Err(e)) => break Some(e),
            Err(_) => break None,
        }
    };
    assert!(
        end.is_some(),
        "the reader did not end after the master was closed (received: {:?})",
        String::from_utf8_lossy(&trailing)
    );
}

/// The receiving side for tests: the loop's reports go to a channel.
enum Ev {
    Output(String),
    // Only the Unix directory test reads the value: Windows cannot read a process's cwd.
    #[cfg_attr(not(unix), allow(dead_code))]
    Cwd(String),
    Exited(bool),
}
struct ChannelEvents(tokio::sync::mpsc::UnboundedSender<Ev>);
impl super::SessionEvents for ChannelEvents {
    fn output(&self, text: String) {
        let _ = self.0.send(Ev::Output(text));
    }
    fn foreground(&self, _name: String) {}
    fn cwd(&self, path: String) {
        let _ = self.0.send(Ev::Cwd(path));
    }
    fn exited(&self, graceful: bool) {
        let _ = self.0.send(Ev::Exited(graceful));
    }
}

/// The pane ends even when the reader gets no EOF after the child exits.
///
/// On Unix the same situation arises when a grandchild (`sleep 20 &`) keeps the slave open.
/// `exited` must arrive, and the task end, well before that sleep does.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_pane_ends_when_the_child_exits_even_if_the_reader_never_sees_eof() {
    #[cfg(unix)]
    let (program, args): (&str, [&str; 2]) = ("/bin/sh", ["-c", "echo pre; sleep 20 & exit 0"]);
    #[cfg(windows)]
    let (program, args): (&str, [&str; 2]) = ("cmd.exe", ["/c", "echo pre& exit 0"]);
    let pty = {
        // Spawning reads the environment (see `run_program_in_pty_with_env`).
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        super::spawn_local_pty(program, &args, None, &[], &[], 80, 24).expect("spawn")
    };
    let (ev_tx, mut ev_rx) = tokio::sync::mpsc::unbounded_channel();
    // Keep the input sender alive: dropping it means "closed by us", and no exit is reported.
    let (in_tx, in_rx) = tokio::sync::mpsc::channel(8);
    let (out_tx, out_rx) = tokio::sync::mpsc::channel(64);
    super::spawn_reader_thread(pty.reader, out_tx);
    let sessions =
        std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
    let task = super::run_io_loop(
        pty.master,
        pty.writer,
        pty.child,
        in_rx,
        out_rx,
        ChannelEvents(ev_tx),
        "t".to_string(),
        0,
        sessions,
    );
    let started = std::time::Instant::now();
    let mut output = String::new();
    let graceful = loop {
        let ev = tokio::time::timeout(std::time::Duration::from_secs(5), ev_rx.recv())
            .await
            .expect("no `exited` 5 seconds after the child exited (waiting for EOF)")
            .expect("the loop went away without signalling");
        match ev {
            Ev::Output(s) => {
                // Answer ConPTY's `ESC[6n` as a terminal would.
                if s.contains("[6n") {
                    in_tx
                        .send(super::PtyInput::Data("[1;1R".to_string()))
                        .await
                        .expect("answer DSR");
                }
                output.push_str(&s);
            }
            Ev::Cwd(_) => {}
            Ev::Exited(g) => break g,
        }
    };
    assert!(graceful, "a child that exited 0 was read as a failure");
    assert!(output.contains("pre"), "the child's output did not arrive: {output:?}");
    assert!(output.contains("[process exited]"), "{output:?}");
    tokio::time::timeout(std::time::Duration::from_secs(2), task)
        .await
        .expect("the loop task did not end after `exited`")
        .expect("the loop panicked");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "waited for the grandchild's sleep to end: {:?}",
        started.elapsed()
    );
}

/// The pane's directory is reported after output, and only when it changes: once at first, once
/// after `cd`. Unix only, as Windows cannot read a process's cwd.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_pane_cwd_is_reported_when_it_changes_and_only_then() {
    let target = std::fs::canonicalize(std::env::temp_dir()).expect("temp dir");
    let script = format!(
        "echo a; sleep 0.4; echo a2; sleep 0.4; cd '{}'; echo b; sleep 0.4; exit 0",
        target.display()
    );
    let pty = {
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        super::spawn_local_pty("/bin/sh", &["-c", &script], None, &[], &[], 80, 24).expect("spawn")
    };
    let (ev_tx, mut ev_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_in_tx, in_rx) = tokio::sync::mpsc::channel(8);
    let (out_tx, out_rx) = tokio::sync::mpsc::channel(64);
    super::spawn_reader_thread(pty.reader, out_tx);
    let sessions =
        std::sync::Arc::new(tokio::sync::Mutex::new(std::collections::HashMap::new()));
    let _task = super::run_io_loop(
        pty.master,
        pty.writer,
        pty.child,
        in_rx,
        out_rx,
        ChannelEvents(ev_tx),
        "t".to_string(),
        0,
        sessions,
    );
    let mut cwds = Vec::new();
    loop {
        let ev = tokio::time::timeout(std::time::Duration::from_secs(5), ev_rx.recv())
            .await
            .expect("did not end within 5 seconds")
            .expect("the loop went away without signalling");
        match ev {
            Ev::Cwd(p) => cwds.push(std::fs::canonicalize(&p).unwrap_or_else(|_| p.into())),
            Ev::Exited(_) => break,
            Ev::Output(_) => {}
        }
    }
    // The starting directory is not assumed (without a cwd it is the test home).
    assert_eq!(cwds.len(), 2, "the directory is reported only on change, so twice: {cwds:?}");
    assert_ne!(cwds[0], target, "test premise: the start and the cd target must differ");
    assert_eq!(cwds[1], target, "the directory after cd did not arrive: {cwds:?}");
}
