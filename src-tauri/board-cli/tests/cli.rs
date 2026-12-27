//! Drives `argotty-board` from outside (the built binary: rc, stdout / stderr). The format itself is covered by
//! the shared tests of `board_doc.rs`.
use std::io::Write;
use std::path::Path;
use std::process::{Command, Output, Stdio};

fn run(board: &Path, pane: Option<&str>, args: &[&str], stdin: &str) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_argotty-board"));
    cmd.args(args)
        .env("ARGOTTY_BOARD", board)
        .env_remove("ARGOTTY_PANE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(p) = pane {
        cmd.env("ARGOTTY_PANE", p);
    }
    let mut child = cmd.spawn().expect("spawn argotty-board");
    child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

fn out(o: &Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn err(o: &Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

#[test]
fn set_then_get_gives_the_section_back_and_leaves_the_others() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    std::fs::write(&board, "## ② ~/b <!-- pane:shell-2 -->\n- theirs\n").unwrap();
    let set = run(&board, Some("shell-1"), &["set"], "doing: step 4\nneed: nothing\n");
    assert!(set.status.success(), "{}", err(&set));
    let get = run(&board, Some("shell-1"), &["get"], "");
    assert_eq!(get.status.code(), Some(0));
    assert_eq!(out(&get), "doing: step 4\nneed: nothing\n");
    let theirs = run(&board, Some("shell-2"), &["get"], "");
    assert_eq!(out(&theirs), "- theirs\n");
}

#[test]
fn set_replaces_rather_than_appends() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    run(&board, Some("shell-1"), &["set"], "first\n");
    run(&board, Some("shell-1"), &["set"], "second\n");
    assert_eq!(out(&run(&board, Some("shell-1"), &["get"], "")), "second\n");
}

#[test]
fn clear_empties_the_section_and_keeps_the_heading_and_the_others() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    std::fs::write(&board, "## ① ~ <!-- pane:shell-1 -->\nmine\n\n## ② ~ <!-- pane:shell-2 -->\ntheirs\n").unwrap();
    let o = run(&board, Some("shell-1"), &["clear"], "");
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let text = std::fs::read_to_string(&board).unwrap();
    assert!(text.contains("## ① ~ <!-- pane:shell-1 -->"), "{text}");
    assert_eq!(out(&run(&board, Some("shell-1"), &["get"], "")), "");
    assert_eq!(out(&run(&board, Some("shell-2"), &["get"], "")), "theirs\n");
}

#[test]
fn clear_without_a_section_writes_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    assert_eq!(run(&board, Some("shell-1"), &["clear"], "").status.code(), Some(0));
    assert!(!board.exists(), "no file is made");
    let closed = "## ✕ ~ <!-- pane:shell-1 closed -->\nold\n";
    std::fs::write(&board, closed).unwrap();
    assert_eq!(run(&board, Some("shell-1"), &["clear"], "").status.code(), Some(0));
    assert_eq!(std::fs::read_to_string(&board).unwrap(), closed, "a closed section is left alone");
}

#[test]
fn without_a_pane_it_is_a_usage_error() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    for cmd in ["get", "set", "clear"] {
        let o = run(&board, None, &[cmd], "x");
        assert_eq!(o.status.code(), Some(2), "{cmd}");
        assert!(err(&o).contains("which pane?"), "{cmd}: {}", err(&o));
    }
    assert!(!board.exists(), "nothing is written");
}

#[test]
fn the_pane_flag_wins_over_the_environment() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    run(&board, Some("shell-1"), &["set", "--pane", "shell-7"], "seven\n");
    assert_eq!(out(&run(&board, Some("shell-7"), &["get"], "")), "seven\n");
    assert_eq!(out(&run(&board, Some("shell-1"), &["get"], "")), "");
}

#[test]
fn a_closed_section_is_refused_and_the_file_is_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let before = "## ✕ ~/old <!-- pane:shell-3 closed -->\n- old\n";
    std::fs::write(&board, before).unwrap();
    let o = run(&board, Some("shell-3"), &["set"], "revive\n");
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("closed"), "{}", err(&o));
    assert_eq!(std::fs::read_to_string(&board).unwrap(), before);
}

#[test]
fn a_forged_heading_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let o = run(&board, Some("shell-1"), &["set"], "ok\n## evil <!-- pane:shell-2 -->\nmine now\n");
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("line 2"), "{}", err(&o));
    assert!(!board.exists());
}

#[test]
fn a_body_over_the_limit_is_refused_without_reading_it_all() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let o = run(&board, Some("shell-1"), &["set"], &"x".repeat(64 * 1024 + 10));
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("limit"), "{}", err(&o));
    assert!(!board.exists());
}

#[test]
fn path_names_the_board_from_the_environment() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let o = run(&board, None, &["path"], "");
    assert_eq!(o.status.code(), Some(0));
    assert_eq!(out(&o).trim_end(), board.display().to_string());
}

#[test]
fn unknown_arguments_are_usage_errors() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    assert_eq!(run(&board, Some("p"), &["append"], "").status.code(), Some(2));
    assert_eq!(run(&board, Some("p"), &["get", "--bogus"], "").status.code(), Some(2));
    assert_eq!(run(&board, Some("p"), &[], "").status.code(), Some(2));
    let help = run(&board, None, &["--help"], "");
    assert_eq!(help.status.code(), Some(0));
    assert!(out(&help).starts_with("usage: argotty-board"));
}

/// Separate processes writing at once all survive (thread concurrency is covered by the tests of `board_store.rs`).
#[test]
fn separate_processes_writing_at_once_all_keep_their_sections() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let children: Vec<_> = (0..12)
        .map(|k| {
            let mut child = Command::new(env!("CARGO_BIN_EXE_argotty-board"))
                .args(["set", "--pane", &format!("shell-{k}")])
                .env("ARGOTTY_BOARD", &board)
                .stdin(Stdio::piped())
                .spawn()
                .unwrap();
            // Start everyone before writing (so startup differences do not serialize them).
            (k, child.stdin.take().unwrap(), child)
        })
        .collect();
    let mut waiting = Vec::new();
    for (k, mut stdin, child) in children {
        stdin.write_all(format!("note {k}\n").as_bytes()).unwrap();
        drop(stdin);
        waiting.push(child);
    }
    for mut c in waiting {
        assert!(c.wait().unwrap().success());
    }
    for k in 0..12 {
        let o = run(&board, Some(&format!("shell-{k}")), &["get"], "");
        assert_eq!(out(&o), format!("note {k}\n"), "shell-{k}");
    }
}

// ─── take (hand-off, `board_handoff.rs`): the person's side (files placed by the UI) is placed by hand here.

/// Stands in for the person: waits for the request (`<pane>.ask`), then places the secret (same shape as the UI's `board_handoff_put`).
fn paste_when_asked(handoff: std::path::PathBuf, pane: &'static str, value: &'static str) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let ask = handoff.join(format!("{pane}.ask"));
        for _ in 0..200 {
            if let Ok(label) = std::fs::read_to_string(&ask) {
                std::fs::write(handoff.join(format!("{pane}.value")), value).unwrap();
                std::fs::remove_file(&ask).unwrap();
                return label;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        panic!("never asked");
    })
}

#[test]
fn take_refuses_without_a_place_to_put_the_secret() {
    let dir = tempfile::tempdir().unwrap();
    let o = run(&dir.path().join("BOARD.md"), Some("shell-1"), &["take", "--ask", "token"], "");
    assert_eq!(o.status.code(), Some(2), "{}", err(&o));
    assert!(err(&o).contains("--into"), "{}", err(&o));
    assert!(!dir.path().join("handoff/shell-1.ask").exists(), "refused before asking");
}

#[test]
fn take_asks_waits_and_writes_the_pasted_value_to_a_private_file() {
    let dir = tempfile::tempdir().unwrap();
    let board = dir.path().join("BOARD.md");
    let person = paste_when_asked(dir.path().join("handoff"), "shell-1", "  sk-123\n");
    let into = dir.path().join("cfg/token");
    let o = run(&board, Some("shell-1"), &["take", "--ask", "Cloudflare API token", "--wait", "10", "--into", into.to_str().unwrap()], "");
    assert!(o.status.success(), "{}", err(&o));
    assert_eq!(person.join().unwrap(), "Cloudflare API token");
    assert_eq!(std::fs::read_to_string(&into).unwrap(), "  sk-123\n", "the CLI writes what was put (the app trims)");
    assert_eq!(out(&o), "", "nothing on stdout with --into");
    assert!(!err(&o).contains("sk-123"), "the value never reaches stderr: {}", err(&o));
    assert!(!dir.path().join("handoff/shell-1.value").exists(), "taken once, then gone");
    assert!(dir.path().join("handoff/shell-1.taken").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&into).unwrap().permissions().mode() & 0o777, 0o600);
    }
}

#[test]
fn take_to_stdout_prints_only_the_value() {
    let dir = tempfile::tempdir().unwrap();
    let person = paste_when_asked(dir.path().join("handoff"), "shell-1", "tok");
    let o = run(&dir.path().join("BOARD.md"), Some("shell-1"), &["take", "--stdout", "--ask", "token", "--wait", "10"], "");
    person.join().unwrap();
    assert!(o.status.success(), "{}", err(&o));
    assert_eq!(out(&o), "tok", "no newline added");
}

#[test]
fn take_ends_with_rc_1_when_the_person_declines() {
    let dir = tempfile::tempdir().unwrap();
    let handoff = dir.path().join("handoff");
    let h = handoff.clone();
    let person = std::thread::spawn(move || {
        for _ in 0..200 {
            if h.join("shell-1.ask").exists() {
                std::fs::write(h.join("shell-1.declined"), "").unwrap();
                std::fs::remove_file(h.join("shell-1.ask")).unwrap();
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        panic!("never asked");
    });
    let o = run(&dir.path().join("BOARD.md"), Some("shell-1"), &["take", "--stdout", "--ask", "token", "--wait", "10"], "");
    person.join().unwrap();
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("cancelled on the board") && err(&o).contains("do not ask again"), "{}", err(&o));
}

#[test]
fn take_gives_up_after_the_wait_and_takes_the_box_away() {
    let dir = tempfile::tempdir().unwrap();
    let o = run(&dir.path().join("BOARD.md"), Some("shell-1"), &["take", "--stdout", "--ask", "token", "--wait", "1"], "");
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("within 1s") && err(&o).contains("ask again"), "{}", err(&o));
    assert!(!dir.path().join("handoff/shell-1.ask").exists(), "the box does not stay after giving up");
}
