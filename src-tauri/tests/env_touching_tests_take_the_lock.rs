//! Tests that touch the process-wide `HOME` or cwd must take the shared lock.
//!
//! # Why this reads the source
//!
//! The failure to prevent is a new test that forgets the lock. It is normally green and fails only
//! when another test happens to swap `HOME` at the same moment, so it does not show up at run time (it
//! appears as one run in twenty).
//!
//! Separate `Mutex`es per module do not wait for each other, so there is exactly one lock. A lock taken
//! only by writers does not protect readers: tests that merely read `HOME` need it too.
//!
//! Reading `HOME` is fine in itself; what is restricted is letting someone else step in while it is read
//! or written.

use std::path::{Path, PathBuf};

/// Spellings that touch process-wide state. To add one, add a line here.
const TOUCHES_SHARED_STATE: &[&str] = &[
    "var(\"HOME\")",
    "set_var(\"HOME\"",
    "set_current_dir",
    "expand_tilde",
    "home_dir()",
    // `create_state` reads `HOME` and looks for the config under it.
    "create_state(",
    // Spawning a child also reads: `CommandBuilder` / `Command` copy the whole `environ` to the
    // child, so they race with `set_var` even though the body never says `HOME`.
    "spawn_local_pty(",
    "CommandBuilder::new",
    "Command::new(",
];

/// Spellings that count as taking the lock. Names of lock-taking helpers belong here too (`run_in_pty`
/// takes `TEST_ENV_LOCK` inside and holds it until the child is up).
const TAKES_THE_LOCK: &[&str] = &["TEST_ENV_LOCK", "run_in_pty"];

fn collect_rs(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.filter_map(Result::ok) {
        let p = e.path();
        if p.is_dir() {
            collect_rs(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

/// Returns (name, body) for each `#[test]`.
fn test_bodies(src: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let bytes = src.as_bytes();
    let mut at = 0;
    while let Some(pos) = src[at..].find("#[test]") {
        let start = at + pos;
        let Some(fn_at) = src[start..].find("fn ") else { break };
        let name_start = start + fn_at + 3;
        let name_end = name_start + src[name_start..].find(['(', '<']).unwrap_or(0);
        let name = src[name_start..name_end].trim().to_string();
        let Some(brace) = src[name_end..].find('{') else { break };
        let mut i = name_end + brace;
        let mut depth = 0usize;
        while i < bytes.len() {
            match bytes[i] {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        i += 1;
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
        out.push((name, src[name_end..i].to_string()));
        at = i;
    }
    out
}

/// Comments are excluded from the check: this very explanation contains the spellings.
fn strip_comments(src: &str) -> String {
    src.lines()
        .map(|l| if l.trim_start().starts_with("//") { "" } else { l })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn every_test_touching_home_or_cwd_takes_the_shared_lock() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs(&src, &mut files);
    files.sort();

    let mut offenders = Vec::new();
    let mut checked = 0usize;

    for path in &files {
        let raw = std::fs::read_to_string(path).expect("readable");
        let body_src = strip_comments(&raw);
        for (name, body) in test_bodies(&body_src) {
            if !TOUCHES_SHARED_STATE.iter().any(|t| body.contains(t)) {
                continue;
            }
            checked += 1;
            if !TAKES_THE_LOCK.iter().any(|l| body.contains(l)) {
                offenders.push(format!(
                    "{}::{name}",
                    path.file_stem().unwrap_or_default().to_string_lossy()
                ));
            }
        }
    }

    // Positive control: the scan sees something. Without it, a broken `test_bodies` that found
    // nothing would still pass.
    assert!(
        checked >= 2,
        "only {checked} tests that touch shared state were found: the scan may be missing them"
    );

    // Do not trust helper names. A helper in `TAKES_THE_LOCK` (`run_in_pty`) makes a test that only
    // calls it count as safe, so removing the lock from the helper would leave this check green. Check
    // that the helper itself takes the lock: both "the helper locks" and "the test calls the helper" are
    // required.
    for helper in ["run_in_pty"] {
        let needle = format!("fn {helper}");
        let mut found_def = false;
        let mut takes = false;
        for path in &files {
            let raw = std::fs::read_to_string(path).expect("readable");
            let src = strip_comments(&raw);
            let Some(at) = src.find(&needle) else { continue };
            found_def = true;
            // Take everything from the definition to the next `#[test]` / `fn ` as the body (rough is fine).
            let rest = &src[at + needle.len()..];
            let end = rest.find("#[test]").unwrap_or(rest.len());
            if rest[..end].contains("TEST_ENV_LOCK") {
                takes = true;
            }
        }
        assert!(
            found_def,
            "`TAKES_THE_LOCK` accepts `{helper}`, but there is no `fn {helper}` anywhere\n\
             -> if you removed it, remove it from `TAKES_THE_LOCK` too (a leftover name lets tests through)."
        );
        assert!(
            takes,
            "`{helper}` is listed in `TAKES_THE_LOCK` as a helper that takes the lock,\n\
             but its body has no `TEST_ENV_LOCK`, so every test that calls it is unprotected.\n\
             -> take `crate::TEST_ENV_LOCK.lock()` at the top of the helper,\n\
                or remove the helper from `TAKES_THE_LOCK`."
        );
    }

    assert!(
        offenders.is_empty(),
        "tests that touch `HOME` / the cwd without taking the shared lock:\n  {}\n\
         -> take `crate::TEST_ENV_LOCK.lock()` at the top.\n\
         Reading needs it too: a lock that only writers take does not protect readers.",
        offenders.join("\n  ")
    );
}
