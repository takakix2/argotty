

// A GUI launch without `HOME` must still find `~/.argo/`.
#[test]
fn without_home_the_os_is_asked_for_the_home() {
    let os = || Some(PathBuf::from("/from/the/os"));
    assert_eq!(home_from(None, os), Some(PathBuf::from("/from/the/os")));
    assert_eq!(home_from(Some("".into()), os), Some(PathBuf::from("/from/the/os")));
    assert_eq!(home_from(Some("/home/u".into()), os), Some(PathBuf::from("/home/u")), "HOME wins when set");
    assert_eq!(home_from(None, || None), None);
}

#[test]
fn the_app_and_the_daemon_do_not_share_a_home() {
    // Reads `HOME`, which another test may be swapping (`tests/env_touching_tests_take_the_lock.rs`).
    let _serial = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let Some(app) = config_path() else { return };
    // The daemon's home (berthd / berth, `~/.berth/`). Argotty does not read it, but must never share it.
    let Some(home) = home_dir() else { return };
    let daemon = home.join(".berth");

    assert!(
        app.parent().is_some_and(|d| d.ends_with(".argo")),
        "app settings are not under `~/.argo/`: {}",
        app.display()
    );
    assert!(
        daemon.ends_with(".berth"),
        "the daemon's home is spelled differently: {}",
        daemon.display()
    );
    assert!(
        !app.starts_with(&daemon),
        "app settings are inside the daemon's home: {}",
        app.display()
    );
}

// A config without the key still shows the footer (falling back to `false` would hide it on update).
#[test]
fn an_old_config_without_footer_visible_keeps_the_footer() {
    let full = toml::to_string(&AppConfig::default()).expect("serialize");
    assert!(full.contains("footerVisible"), "{full}");
    let old: String = full.lines().filter(|l| !l.starts_with("footerVisible")).map(|l| format!("{l}\n")).collect();
    let cfg: AppConfig = toml::from_str(&old).expect("parse");
    assert!(cfg.footer_visible);
    assert!(AppConfig::default().footer_visible);
}

#[test]
fn a_missing_config_falls_back_to_the_default_without_writing() {
    let dir = std::env::temp_dir().join(format!("argo-6-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    // Argotty knows nothing of berth's settings file even when it sits next door (`~/.berth/config.toml`).
    let berth = dir.join(".berth");
    std::fs::create_dir_all(&berth).unwrap();
    std::fs::write(
        berth.join("config.toml"),
        "default-shell = \"hsh\"\n\n[env]\nCLAUDE_CODE_SHELL = \"~/.local/libexec/hsh-as-bash/bash\"\n",
    )
    .unwrap();
    let primary = dir.join(".argo").join("config.toml");
    let got = load_from_file_in(Some(primary.clone()), Some(dir.join("no-hsh-home")));
    assert_eq!(
        toml::to_string(&got).unwrap(),
        toml::to_string(&AppConfig::default()).unwrap(),
        "the default when nothing exists"
    );
    assert!(!primary.exists(), "fell back to the default but wrote the primary file");
    let _ = std::fs::remove_dir_all(&dir);
}
use super::*;

// JSON is the Tauri IPC format (load_app_config / save_app_config); TOML is on disk (config.toml).
// Pin both serde paths.
#[test]
fn test_default_config_serialization_roundtrip() {
    let config = AppConfig::default();
    let json = serde_json::to_string_pretty(&config).unwrap();
    let parsed: AppConfig = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.font_size, 14);
    assert_eq!(parsed.theme, "lethe");
    assert_eq!(parsed.ui_theme, "dark");
    assert!(!parsed.semi_auto_ssh_restore);
    assert_eq!(parsed.default_shell, "");
    assert_eq!(parsed.ui_font_size, 14);
    assert!(parsed.ui_font_family.contains("Sarasa Term J"));
}

/// Existing users' `config.toml` has no `newTabCwd`: it must fall to the default (`"home"`), so that
/// adding a setting never makes existing files unreadable.
#[test]
fn an_existing_config_without_new_tab_cwd_still_loads() {
    let toml_without = r#"
fontSize = 19
fontFamily = "Menlo"
theme = "lethe"
cursorStyle = "block"
cursorBlink = true
dialect = "bash"
showExtraKeys = false
"#;
    let config: AppConfig = toml::from_str(toml_without).unwrap();
    assert_eq!(config.new_tab_cwd, "home", "the default is $HOME");

    // Negative control: an explicit value gets through (not overwritten by the default).
    let toml_with = format!("{toml_without}newTabCwd = \"inherit\"\n");
    let config: AppConfig = toml::from_str(&toml_with).unwrap();
    assert_eq!(config.new_tab_cwd, "inherit");
}

#[test]
fn test_camel_case_deserialization() {
    let json = r#"{
            "fontSize": 18,
            "fontFamily": "Menlo",
            "theme": "cyber",
            "cursorStyle": "bar",
            "cursorBlink": false,
            "dialect": "hermes",
            "showExtraKeys": false,
            "semiAutoSshRestore": true
        }"#;
    // Parses with the default "dark" even without uiTheme (backward compatibility).
    let config: AppConfig = serde_json::from_str(json).unwrap();
    assert_eq!(config.font_size, 18);
    assert_eq!(config.theme, "cyber");
    assert_eq!(config.dialect, "hermes");
    assert_eq!(config.ui_theme, "dark");
    assert!(config.semi_auto_ssh_restore);
    // Without defaultShell the default is the empty string (backward compatibility).
    assert_eq!(config.default_shell, "");
    // Without uiFontFamily / uiFontSize the defaults apply (backward compatibility).
    assert_eq!(config.ui_font_size, 14);
    assert!(config.ui_font_family.contains("Sarasa Term J"));
}

// Values sent to the windows must be present even when empty. If omitted, the receiving window keeps the
// previous value (`configBus.ts` overwrites only the fields that arrive), so an effect switched off would stay.
// Only `keybind` is omitted when empty (so no `[keybind]` section is written); the page reads it only at startup.
#[test]
fn a_field_set_back_to_empty_still_reaches_the_other_windows() {
    let sent = toml::to_string_pretty(&AppConfig::default()).unwrap();
    for key in ["effect", "profile", "backgroundColor", "defaultShell"] {
        assert!(sent.contains(&format!("{key} = \"\"")), "{key} is left out when empty:\n{sent}");
    }
}

// Configs older than the backdrop switch: on if a backdrop was chosen, off if not. A present field (even false) is kept.
#[test]
fn a_config_from_before_the_backdrop_switch_keeps_its_sakura() {
    // Remove the two fields from the default config and add the given lines (other required fields remain, as an old version wrote them).
    let base: String = toml::to_string_pretty(&AppConfig::default())
        .unwrap()
        .lines()
        .filter(|l| !l.starts_with("backdropEnabled") && !l.starts_with("backdrop "))
        .map(|l| format!("{l}\n"))
        .collect();
    let read = |lines: &str| {
        let text = format!("{lines}{base}");
        let mut config: AppConfig = toml::from_str(&text).unwrap();
        fill_backdrop_switch(&text, &mut config);
        config
    };
    let sakura = read("backdrop = \"sakura\"\n");
    assert!(sakura.backdrop_enabled);
    assert_eq!(sakura.backdrop, "sakura");
    assert!(!read("backdrop = \"\"\n").backdrop_enabled);
    assert!(!read("").backdrop_enabled);
    // After one save the field exists, and the migration does not override a choice to turn it off.
    assert!(!read("backdropEnabled = false\nbackdrop = \"sakura\"\n").backdrop_enabled);
    // Saving writes the field, so the migration happens once.
    assert!(toml::to_string_pretty(&sakura).unwrap().contains("backdropEnabled = true"));
}

// The board's open state and width moved to `state.toml` (`ui_state.rs`). The two lines left in an old
// `config.toml` must parse (otherwise the whole config falls to defaults) and disappear on the next save.
#[test]
fn the_board_state_left_in_an_old_config_is_read_past_and_dropped_on_save() {
    let current = AppConfig { font_size: 19, board_font_size: 16, ..Default::default() };
    let old = format!("boardOpen = true\nboardWidth = 512\n{}", toml::to_string_pretty(&current).unwrap());
    let config: AppConfig = toml::from_str(&old).unwrap();
    assert_eq!(config.font_size, 19);
    let saved = toml::to_string_pretty(&config).unwrap();
    assert!(!saved.contains("boardOpen") && !saved.contains("boardWidth"), "{saved}");
    assert!(saved.contains("boardFontSize = 16"));
}

// serde round trip of the on-disk format (config.toml).
#[test]
fn test_toml_serialization_roundtrip() {
    let config = AppConfig {
        default_shell: "zsh".to_string(),
        ..Default::default()
    };
    let text = toml::to_string_pretty(&config).unwrap();
    // Keys are rename_all="camelCase" (same as IPC): bare keys that can be edited by hand.
    assert!(text.contains("defaultShell = \"zsh\""));
    let parsed: AppConfig = toml::from_str(&text).unwrap();
    assert_eq!(parsed.font_size, 14);
    assert_eq!(parsed.theme, "lethe");
    assert_eq!(parsed.default_shell, "zsh");
    assert_eq!(parsed.ui_font_size, 14);
}

// Line height and scrollback: an old config.toml without the keys gets 1.0 and 10,000; values survive a round trip.
#[test]
fn test_line_height_and_scrollback_default_and_roundtrip() {
    let full = toml::to_string_pretty(&AppConfig::default()).unwrap();
    let without: String = full
        .lines()
        .filter(|l| !l.starts_with("lineHeight") && !l.starts_with("scrollback"))
        .map(|l| format!("{l}\n"))
        .collect();
    let old: AppConfig = toml::from_str(&without).unwrap();
    assert_eq!((old.line_height, old.scrollback), (1.0, 10_000));
    let config = AppConfig { line_height: 1.25, scrollback: 50_000, ..Default::default() };
    let parsed: AppConfig = toml::from_str(&toml::to_string_pretty(&config).unwrap()).unwrap();
    assert_eq!((parsed.line_height, parsed.scrollback), (1.25, 50_000));
}

// A [keybind] removed by hand is not brought back by a running window's save.
#[test]
fn test_saving_keeps_the_keybind_that_is_on_disk() {
    let mut in_memory = AppConfig::default();
    in_memory.keybind.insert("find".into(), "ctrl+alt+f".into());
    in_memory.font_size = 20;
    let on_disk = AppConfig::default(); // after [keybind] was removed by hand
    let saved = keep_file_owned_fields(in_memory, &on_disk);
    assert!(saved.keybind.is_empty());
    assert_eq!(saved.font_size, 20, "a field changed on screen comes from memory");
}

// Issue command: there is no control for it on screen, so a save from the page (which does not know the field) must not erase it.
#[test]
fn test_saving_keeps_the_issues_command_that_is_on_disk() {
    let from_the_screen = AppConfig::default(); // the frontend has no issuesCommand
    let on_disk = AppConfig {
        issues_command: "forge list {repo}".into(),
        issues_url: "https://git.example/{owner}/{repo}/issues/{n}".into(),
        ..AppConfig::default()
    };
    let saved = keep_file_owned_fields(from_the_screen, &on_disk);
    assert_eq!(saved.issues_command, "forge list {repo}");
    assert_eq!(saved.issues_url, "https://git.example/{owner}/{repo}/issues/{n}");
    let toml = toml::to_string_pretty(&saved).unwrap();
    assert!(toml.contains(r#"issuesCommand = "forge list {repo}""#), "{toml}");
}

// Key binding overrides: the [keybind] section survives a round trip; empty when absent.
#[test]
fn test_keybind_table_roundtrips() {
    let mut config = AppConfig::default();
    config.keybind.insert("find".into(), "ctrl+alt+f".into());
    config.keybind.insert("toggleBoard".into(), String::new());
    let text = toml::to_string_pretty(&config).unwrap();
    assert!(text.contains("[keybind]"), "{text}");
    let parsed: AppConfig = toml::from_str(&text).unwrap();
    assert_eq!(parsed.keybind.get("find").map(String::as_str), Some("ctrl+alt+f"));
    assert_eq!(parsed.keybind.get("toggleBoard").map(String::as_str), Some(""));
    assert!(AppConfig::default().keybind.is_empty());
    // Not even the [keybind] header is written when empty.
    let empty = toml::to_string_pretty(&AppConfig::default()).unwrap();
    assert!(!empty.contains("[keybind]"), "{empty}");
}

// Copy on select: on even for an old config.toml without the key (the default is on).
#[test]
fn test_copy_on_select_is_on_for_an_old_config() {
    let full = toml::to_string_pretty(&AppConfig::default()).unwrap();
    assert!(full.contains("copyOnSelect = true"), "{full}");
    let without: String = full.lines().filter(|l| !l.starts_with("copyOnSelect")).map(|l| format!("{l}\n")).collect();
    let old: AppConfig = toml::from_str(&without).unwrap();
    assert!(old.copy_on_select, "an old config without the key keeps copying on select");
}

// Board intro: shown even for an old config.toml without the key (the default is shown).
#[test]
fn test_board_intro_is_on_for_an_old_config() {
    let full = toml::to_string_pretty(&AppConfig::default()).unwrap();
    assert!(full.contains("boardIntro = true"), "{full}");
    let without: String = full.lines().filter(|l| !l.starts_with("boardIntro")).map(|l| format!("{l}\n")).collect();
    let old: AppConfig = toml::from_str(&without).unwrap();
    assert!(old.board_intro, "an old config without the key still shows the intro");
}

// Git in the footer: shown even for an old config.toml without the key (the default is shown).
#[test]
fn test_footer_git_is_on_for_an_old_config() {
    let full = toml::to_string_pretty(&AppConfig::default()).unwrap();
    assert!(full.contains("footerGit = true"), "{full}");
    let without: String = full.lines().filter(|l| !l.starts_with("footerGit")).map(|l| format!("{l}\n")).collect();
    let old: AppConfig = toml::from_str(&without).unwrap();
    assert!(old.footer_git, "an old config without the key shows git in the footer");
}

// Board font size: an old config.toml without the key gets 0 (follow the UI font); values survive a round trip.
#[test]
fn test_board_font_size_defaults_to_follow_and_roundtrips() {
    let full = toml::to_string_pretty(&AppConfig::default()).unwrap();
    let without: String = full.lines().filter(|l| !l.starts_with("boardFontSize")).map(|l| format!("{l}\n")).collect();
    assert!(!without.contains("boardFontSize") && full.contains("boardFontSize"));
    let old: AppConfig = toml::from_str(&without).unwrap();
    assert_eq!(old.board_font_size, 0);
    let config = AppConfig { board_font_size: 22, ..Default::default() };
    let text = toml::to_string_pretty(&config).unwrap();
    assert!(text.contains("boardFontSize = 22"), "{text}");
    let parsed: AppConfig = toml::from_str(&text).unwrap();
    assert_eq!(parsed.board_font_size, 22);
}

// TOML missing keys the old JSON did not have (defaultShell etc.) still loads with defaults (backward compatibility).
#[test]
fn test_toml_missing_keys_fallback() {
    let text = r#"
fontSize = 18
fontFamily = "Menlo"
theme = "lethe"
cursorStyle = "bar"
cursorBlink = false
dialect = "bash"
showExtraKeys = true
"#;
    let config: AppConfig = toml::from_str(text).unwrap();
    assert_eq!(config.font_size, 18);
    assert_eq!(config.default_shell, "");
    assert_eq!(config.ui_theme, "dark");
    assert_eq!(config.ui_font_size, 14);
}
