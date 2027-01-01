//! Signing out and in again, over the public functions. One test: the settings folder is the process's.

use navii_sync::{self as app, Event, Slot};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

fn scratch() -> PathBuf {
    let base = std::env::temp_dir().join(format!("navii-pause-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(base.join("memory")).unwrap();
    // Nothing of the person's own: not the settings, not an installed service, not Claude's folders.
    for name in ["HOME", "USERPROFILE"] {
        std::env::set_var(name, &base);
    }
    std::env::set_var("CLAUDE_CONFIG_DIR", base.join(".claude"));
    std::env::set_var("TABULA_MEMORY_SYNC_HOME", base.join("settings"));
    base
}

fn settings(base: &Path, name: &str) -> PathBuf {
    base.join("settings").join(name)
}

fn put(base: &Path, name: &str, value: Value) {
    std::fs::create_dir_all(base.join("settings")).unwrap();
    std::fs::write(settings(base, name), value.to_string()).unwrap();
}

fn config(base: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(settings(base, "config.json")).unwrap()).unwrap()
}

fn account(email: &str) -> Value {
    json!({ "server": "http://127.0.0.1:1", "email": email, "refresh_token": "secret-r", "device_id": "device-01",
            "folder": "", "vault_id": "", "salt": "", "phrase": "secret-p", "keybox_key": "secret-k" })
}

#[test]
fn signing_out_keeps_the_place_but_no_secret() {
    let base = scratch();
    put(&base, "config.json", account("me@example.com"));
    put(
        &base,
        "claude.json",
        json!({ "folder": base.join("memory"), "vault_id": "v", "salt": "s" }),
    );
    put(
        &base,
        "claude-state.json",
        json!({ "vault_id": "v", "since": 7, "last_sync": 1, "files": {} }),
    );

    app::pause().unwrap();
    assert_eq!(app::paused().unwrap().as_deref(), Some("me@example.com"));
    assert_eq!(app::configured_folder(Slot::Claude).unwrap(), None);
    assert!(settings(&base, "claude-state.json").exists());
    for file in std::fs::read_dir(base.join("settings")).unwrap().flatten() {
        let text = std::fs::read_to_string(file.path()).unwrap();
        assert!(!text.contains("secret"), "{:?}", file.file_name());
    }

    // Another account comes and goes: it cannot take over, and what waits still waits.
    put(&base, "config.json", account("other@example.com"));
    assert_eq!(
        app::claude_resume().unwrap_err(),
        "paused for another account"
    );
    app::pause().unwrap();
    assert_eq!(app::paused().unwrap().as_deref(), Some("me@example.com"));
    assert!(settings(&base, "claude-state.json").exists());
    assert_eq!(config(&base)["email"], "");

    if let Ok(server) = std::env::var("NAVII_SYNC_TEST_SERVER") {
        against_a_server(&base, &server);
    }
    // Deleting the other account leaves it; deleting its own takes everything.
    put(&base, "config.json", account("me@example.com"));
    put(
        &base,
        "claude.json",
        json!({ "folder": base.join("memory"), "vault_id": "v", "salt": "s" }),
    );
    put(
        &base,
        "claude-state.json",
        json!({ "vault_id": "v", "since": 7, "last_sync": 1, "files": {} }),
    );
    app::pause().unwrap();
    app::forget_paused("other@example.com").unwrap();
    assert!(app::paused().unwrap().is_some());
    app::forget_paused("Me@example.com").unwrap();
    assert_eq!(app::paused().unwrap(), None);
    assert!(!settings(&base, "claude-state.json").exists());
    assert!(!settings(&base, "claude.paused.json").exists());
    std::fs::remove_dir_all(&base).unwrap();
}

/// One round of `run`.
fn round() -> app::Report {
    let stop = Arc::new(AtomicBool::new(false));
    let (seen, mut done) = (stop.clone(), None);
    app::run(Slot::Claude, stop, &mut |event| match event {
        Event::Synced(report) => {
            done.get_or_insert(report);
            seen.store(true, Ordering::Relaxed);
        }
        Event::Failed(problem) => panic!("{problem}"),
        _ => {}
    })
    .unwrap();
    done.unwrap()
}

/// The account's only vault, as the server lists it.
fn vault(server: &str, token: &str) -> Value {
    let all: Value = reqwest::blocking::Client::new()
        .get(format!("{server}/v1/vaults"))
        .bearer_auth(token)
        .header("X-Device-Id", "device-01")
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(all["vaults"].as_array().unwrap().len(), 1, "{all}");
    all["vaults"][0].clone()
}

/// With `wrangler dev test/dev-entry.ts` (server/), and the tokens of two new accounts in
/// TABULA_MEMORY_SYNC_ID_TOKEN and NAVII_SYNC_TEST_OTHER_TOKEN.
fn against_a_server(base: &Path, server: &str) {
    let note = |name: &str| base.join("memory").join(name);
    std::fs::remove_dir_all(base.join("settings")).unwrap();
    // What `login` leaves, with a key any password could have made.
    let sign_in = || {
        let key = "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE=";
        put(
            base,
            "config.json",
            json!({ "server": "", "email": "me@example.com", "refresh_token": "r", "device_id": "device-01",
            "folder": "", "vault_id": "", "salt": "", "phrase": "", "keybox_key": key }),
        );
    };
    sign_in();
    std::fs::write(note("edited.md"), "before").unwrap();
    std::fs::write(note("removed.md"), "x").unwrap();
    app::setup(Slot::Claude, &base.join("memory"), server)
        .unwrap()
        .create()
        .unwrap();
    assert_eq!(round().sent, 2);

    app::pause().unwrap();
    std::fs::write(note("edited.md"), "changed while signed out").unwrap();
    std::fs::remove_file(note("removed.md")).unwrap();
    std::fs::write(note("new.md"), "written while signed out").unwrap();

    sign_in();
    app::claude_resume().unwrap();
    assert_eq!(app::paused().unwrap(), None);
    let report = round();
    assert_eq!(
        (report.sent, report.deleted, report.received),
        (2, 1, 0),
        "{report:?}"
    );
    assert!(
        report.conflicts.is_empty() && report.problems.is_empty(),
        "{report:?}"
    );
    assert_eq!(
        std::fs::read_to_string(note("edited.md")).unwrap(),
        "changed while signed out"
    );
    println!("resumed against the server");

    let first = vault(
        server,
        &std::env::var("TABULA_MEMORY_SYNC_ID_TOKEN").unwrap(),
    );
    assert_eq!(first["kind"], "memory");
    // The same vault in another account, made by a client that did not say its kind.
    let other = std::env::var("NAVII_SYNC_TEST_OTHER_TOKEN").unwrap();
    let id = first["vault_id"].as_str().unwrap();
    let made = reqwest::blocking::Client::new()
        .put(format!("{server}/v1/vaults/{id}"))
        .bearer_auth(&other)
        .header("X-Device-Id", "device-01")
        .json(&json!({ "salt": first["salt"], "label": first["label"] }))
        .send()
        .unwrap();
    assert!(made.status().is_success());
    assert_eq!(vault(server, &other)["kind"], Value::Null);
    std::env::set_var("TABULA_MEMORY_SYNC_ID_TOKEN", &other);
    round();
    let told = vault(server, &other);
    assert_eq!(told["kind"], "memory");
    assert_eq!(
        (&told["salt"], &told["label"]),
        (&first["salt"], &first["label"])
    );
    println!("an older vault was told its kind");
}
