use super::*;

#[test]
fn numstat_reads_counts_binaries_and_renames() {
    let out = b"12\t3\tsrc/a.ts\0-\t-\tlogo.png\x001\t1\t\0old name.rs\0new name.rs\0";
    let files = parse_numstat_z(out);
    assert_eq!(
        files,
        vec![
            ChangedFile { path: "src/a.ts".into(), added: Some(12), deleted: Some(3), untracked: false },
            ChangedFile { path: "logo.png".into(), added: None, deleted: None, untracked: false },
            ChangedFile { path: "new name.rs".into(), added: Some(1), deleted: Some(1), untracked: false },
        ]
    );
}

#[test]
fn log_lines_keep_the_graph_and_split_the_fields() {
    let out = "* \x1fabc1234\x1fHEAD -> main, origin/main\x1fFix it\n|\\  \n| * \x1fdef5678\x1f\x1fA | B\n";
    let lines = parse_log(out);
    assert_eq!(lines[0].hash.as_deref(), Some("abc1234"));
    assert_eq!(lines[0].refs, "HEAD -> main, origin/main");
    assert_eq!(lines[0].subject, "Fix it");
    assert_eq!(lines[1].hash, None, "a line of graph only");
    assert_eq!(lines[2].subject, "A | B");
}

#[test]
fn owner_and_repo_from_the_usual_remotes() {
    let want = |o: &str, r: &str| Some((o.to_string(), r.to_string()));
    assert_eq!(owner_repo("forge:alice/argotty.git"), want("alice", "argotty"));
    assert_eq!(owner_repo("git@github.com:rheon-protocol/spec.git"), want("rheon-protocol", "spec"));
    assert_eq!(owner_repo("https://github.com/o/r"), want("o", "r"));
    assert_eq!(owner_repo("ssh://git@192.0.2.10:222/alice/argotty.git"), want("alice", "argotty"));
    assert_eq!(owner_repo("https://github.com/o/r;rm -rf ~"), None, "only plain names go into a command");
}

#[test]
fn the_issues_command_fills_in_names_and_falls_back_to_gh_on_github() {
    assert_eq!(
        issues_command("forge list {repo}", Some("forge:alice/argotty.git")).as_deref(),
        Some("forge list argotty")
    );
    assert_eq!(
        issues_command("", Some("git@github.com:o/r.git")).as_deref(),
        Some("gh issue list --repo o/r")
    );
    assert_eq!(issues_command("", Some("forge:alice/argotty.git")), None, "no setting, not GitHub");
    assert_eq!(issues_command("", None), None);
    assert_eq!(issues_command("forge list {repo}", None), None, "{{repo}} with no origin");
    assert_eq!(issues_command("my-issues", None).as_deref(), Some("my-issues"), "no placeholders");
}

#[test]
fn a_path_must_stay_inside_the_repo() {
    assert!(safe_relative("src/a.ts"));
    assert!(safe_relative("日本語 名前.md"));
    for bad in ["", "/etc/passwd", "../x", "a/../../b", "./a"] {
        assert!(!safe_relative(bad), "{bad}");
    }
}

#[test]
fn ansi_is_dropped() {
    assert_eq!(strip_ansi("\x1b[1;32m#26\x1b[0m title\r\n\x1b]8;;http://x\x1b\\link\x1b]8;;\x07"), "#26 title\nlink");
}

#[test]
fn clip_cuts_on_a_character_boundary() {
    let s = "あ".repeat(MAX_BYTES); // 3 bytes each
    let t = clip(s.into_bytes());
    assert!(t.truncated);
    assert!(t.text.len() <= MAX_BYTES && t.text.chars().all(|c| c == 'あ'));
}

/// Real git against this repository (does nothing without git).
#[test]
fn real_repo_log_and_show() {
    let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let here = env!("CARGO_MANIFEST_DIR");
    let Some(lines) = log(here) else { return };
    let first = lines.iter().find_map(|l| l.hash.clone()).expect("a commit");
    let shown = show(here, &first).expect("git show of a commit from git log");
    assert!(shown.text.contains(&first[..7]) || shown.text.starts_with("commit"), "{}", &shown.text[..80.min(shown.text.len())]);
    assert_eq!(show(here, "--output=/tmp/x"), None, "only hex goes in");
    assert!(changes(here).is_some());
    assert_eq!(changes(std::env::temp_dir().to_str().unwrap()), None);
}

/// In a repository without commits a staged file shows as changed (the base is the empty tree).
#[test]
fn a_repo_without_commits_shows_what_is_staged() {
    let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("argotty-git-view-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let cwd = dir.to_str().unwrap();
    let git = |args: &[&str]| {
        let mut c = git_command(cwd)?;
        c.args(args);
        run_capture(c, GIT_TIMEOUT)
    };
    if git(&["init", "-q"]).map(|r| r.0) != Some(0) {
        let _ = std::fs::remove_dir_all(&dir);
        return; // no git on this machine
    }
    std::fs::write(dir.join("a.txt"), "a\n").unwrap();
    std::fs::write(dir.join("b.txt"), "b\n").unwrap();
    assert_eq!(git(&["add", "a.txt"]).map(|r| r.0), Some(0));

    let list = changes(cwd).expect("inside a repo");
    let staged = list.iter().find(|f| f.path == "a.txt").expect("the staged file is listed");
    assert!(!staged.untracked);
    assert_eq!((staged.added, staged.deleted), (Some(1), Some(0)));
    assert!(list.iter().any(|f| f.path == "b.txt" && f.untracked), "the untracked one too");
    let diff = file_diff(cwd, "a.txt", false).expect("a diff against the empty tree");
    assert!(diff.text.contains("+a"), "{}", diff.text);
    let _ = std::fs::remove_dir_all(&dir);
}

/// From a subdirectory the listed paths are from the root and their diffs open (untracked files
/// are all listed from the root too).
#[test]
fn from_a_subdirectory_the_paths_are_from_the_root_and_their_diffs_open() {
    let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("argotty-git-view-sub-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    let top = dir.to_str().unwrap();
    let git = |args: &[&str]| {
        let mut c = git_command(top)?;
        c.args(args);
        run_capture(c, GIT_TIMEOUT)
    };
    if git(&["init", "-q"]).map(|r| r.0) != Some(0) {
        let _ = std::fs::remove_dir_all(&dir);
        return; // no git on this machine
    }
    std::fs::write(dir.join("sub/a.txt"), "a\n").unwrap();
    assert_eq!(git(&["add", "."]).map(|r| r.0), Some(0));
    assert_eq!(git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "i"]).map(|r| r.0), Some(0));
    std::fs::write(dir.join("sub/a.txt"), "a\nb\n").unwrap();
    std::fs::write(dir.join("sub/new.txt"), "n\n").unwrap();
    std::fs::write(dir.join("top.txt"), "t\n").unwrap();

    let sub = dir.join("sub");
    let sub = sub.to_str().unwrap();
    let list = changes(sub).expect("inside a repo");
    let mut paths: Vec<(&str, bool)> = list.iter().map(|f| (f.path.as_str(), f.untracked)).collect();
    paths.sort();
    assert_eq!(paths, [("sub/a.txt", false), ("sub/new.txt", true), ("top.txt", true)]);
    let diff = file_diff(sub, "sub/a.txt", false).expect("the tracked diff opens");
    assert!(diff.text.contains("+b"), "{}", diff.text);
    let diff = file_diff(sub, "sub/new.txt", true).expect("the untracked one opens");
    assert!(diff.text.contains("+n"), "{}", diff.text);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn issue_urls_from_the_setting_or_the_origin() {
    let u = |t: &str, o: Option<&str>| issue_url(t, o, 26);
    assert_eq!(
        u("https://git.example.com/{owner}/{repo}/issues/{n}", Some("forge:alice/argotty.git")).as_deref(),
        Some("https://git.example.com/alice/argotty/issues/26")
    );
    assert_eq!(u("", Some("git@github.com:o/r.git")).as_deref(), Some("https://github.com/o/r/issues/26"));
    assert_eq!(u("", Some("https://git.example.org/o/r.git")).as_deref(), Some("https://git.example.org/o/r/issues/26"));
    assert_eq!(u("", Some("https://user@git.example.org/o/r")).as_deref(), Some("https://git.example.org/o/r/issues/26"));
    assert_eq!(u("", Some("forge:alice/argotty.git")), None, "an ssh alias says nothing about the web address");
    assert_eq!(u("https://x/{owner}/{repo}/issues", Some("forge:o/r")), None, "a template without {{n}}");
    assert_eq!(u("javascript:alert({n})", None), None, "only http(s)");
    assert_eq!(u("file:///{n}", None), None);
}

/// Real git: a repository has a stamp that changes when `.git/index` does; outside it is `None`.
#[test]
fn the_stamp_moves_when_git_state_does() {
    let _env = crate::TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!("argotty-stamp-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let cwd = dir.to_str().unwrap().to_string();
    let Some(mut init) = git_command(&cwd) else { return }; // does nothing without git
    assert_eq!(stamp(&cwd), None, "not a repo yet");
    init.args(["init", "-q"]);
    assert!(run_capture(init, GIT_TIMEOUT).is_some_and(|(c, _)| c == 0));
    // Look it up under another spelling (trailing /) instead of waiting out the 10 seconds for which
    // "outside" is cached.
    let cwd2 = format!("{cwd}/");
    let a = stamp(&cwd2).expect("a repo now");
    std::fs::write(dir.join("a.txt"), "a").unwrap();
    let mut add = git_command(&cwd2).unwrap();
    add.args(["add", "a.txt"]);
    assert!(run_capture(add, GIT_TIMEOUT).is_some_and(|(c, _)| c == 0));
    let b = stamp(&cwd2).unwrap();
    assert_ne!(a, b, "git add writes the index");
    let _ = std::fs::remove_dir_all(&dir);
}

