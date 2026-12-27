use super::*;

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("argotty-profiles-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn names_that_cannot_be_a_file_on_every_os_are_refused() {
    for ok in ["night", "夜", "Demo 2", "a.b"] {
        assert!(valid_name(ok), "{ok:?}");
    }
    for bad in ["", " night", "night ", ".hidden", "night.", "a/b", "a\\b", "a:b", "what?", "CON", "com1", "LPT9", "a\nb"] {
        assert!(!valid_name(bad), "{bad:?}");
    }
    assert!(!valid_name(&"x".repeat(MAX_NAME_CHARS + 1)));
    assert!(valid_name("com0") && valid_name("comic"));
}

#[test]
fn what_is_saved_from_a_config_lays_back_over_another() {
    let d = dir("round");
    let night = AppConfig { font_size: 19, theme: "dracula".to_string(), cursor_blink: false, ..Default::default() };
    write_in(&d, "night", &Appearance::of(&night)).unwrap();

    let mut config = AppConfig { default_shell: "zsh".to_string(), ..Default::default() };
    read_in(&d, "night").unwrap().lay_over(&mut config);
    assert_eq!((config.font_size, config.theme.as_str(), config.cursor_blink), (19, "dracula", false));
    // Fields that are not appearance stay.
    assert_eq!(config.default_shell, "zsh");
}

// A profile from before the background switch: on if a background is named, off if it is empty,
// nothing laid over if neither is there.
#[test]
fn a_profile_from_before_the_backdrop_switch_keeps_its_sakura() {
    let d = dir("backdrop");
    fs::write(file_of(&d, "spring"), "[appearance]\nbackdrop = \"sakura\"\n").unwrap();
    fs::write(file_of(&d, "plain"), "[appearance]\nbackdrop = \"\"\n").unwrap();
    fs::write(file_of(&d, "big"), "[appearance]\nfontSize = 30\n").unwrap();
    fs::write(file_of(&d, "off"), "[appearance]\nbackdropEnabled = false\nbackdrop = \"sakura\"\n").unwrap();
    assert_eq!(read_in(&d, "spring").unwrap().backdrop_enabled, Some(true));
    assert_eq!(read_in(&d, "plain").unwrap().backdrop_enabled, Some(false));
    assert_eq!(read_in(&d, "big").unwrap().backdrop_enabled, None);
    assert_eq!(read_in(&d, "off").unwrap().backdrop_enabled, Some(false));
}

#[test]
fn fields_a_profile_does_not_write_keep_the_config_value() {
    let d = dir("partial");
    fs::write(file_of(&d, "big"), "[appearance]\nfontSize = 30\n").unwrap();
    let mut config = AppConfig { theme: "dracula".to_string(), ..Default::default() };
    read_in(&d, "big").unwrap().lay_over(&mut config);
    assert_eq!((config.font_size, config.theme.as_str()), (30, "dracula"));
}

#[test]
fn writing_keeps_the_sections_this_version_does_not_know() {
    let d = dir("keep");
    fs::write(file_of(&d, "work"), "[keys]\nsplitRight = \"ctrl+d\"\n\n[appearance]\nfontSize = 12\n").unwrap();
    write_in(&d, "work", &Appearance::of(&AppConfig { font_size: 20, ..Default::default() })).unwrap();
    let text = fs::read_to_string(file_of(&d, "work")).unwrap();
    assert!(text.contains("splitRight = \"ctrl+d\""), "{text}");
    assert_eq!(read_in(&d, "work").unwrap().font_size, Some(20));
}

#[test]
fn writing_the_same_appearance_does_not_touch_the_file() {
    let d = dir("same");
    let appearance = Appearance::of(&AppConfig::default());
    write_in(&d, "p", &appearance).unwrap();
    let path = file_of(&d, "p");
    let stamp = fs::metadata(&path).unwrap().modified().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(20));
    write_in(&d, "p", &appearance).unwrap();
    assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), stamp);
    // Different content is written.
    write_in(&d, "p", &Appearance { font_size: Some(99), ..appearance }).unwrap();
    assert_eq!(read_in(&d, "p").unwrap().font_size, Some(99));
}

#[test]
fn a_broken_profile_is_neither_read_nor_overwritten() {
    let d = dir("broken");
    fs::write(file_of(&d, "bad"), "[appearance\n").unwrap();
    assert_eq!(read_in(&d, "bad"), Err(ProfileError::Unreadable));
    assert_eq!(write_in(&d, "bad", &Appearance::default()), Err(ProfileError::Unreadable));
    assert_eq!(fs::read_to_string(file_of(&d, "bad")).unwrap(), "[appearance\n");
    // A wrong field type is also "cannot be parsed".
    fs::write(file_of(&d, "typed"), "[appearance]\nfontSize = \"big\"\n").unwrap();
    assert_eq!(read_in(&d, "typed"), Err(ProfileError::Unreadable));
    assert_eq!(read_in(&d, "absent"), Err(ProfileError::NotFound));
}

#[test]
fn renaming_keeps_the_content_and_never_overwrites() {
    let d = dir("rename");
    let text = "[keys]\nx = 1\n\n[appearance]\nfontSize = 12\n";
    fs::write(file_of(&d, "work"), text).unwrap();
    fs::write(file_of(&d, "Home"), "[appearance]\nfontSize = 20\n").unwrap();

    assert_eq!(rename_in(&d, "work", "home"), Err(ProfileError::Exists), "case ignored");
    assert_eq!(rename_in(&d, "work", "a/b"), Err(ProfileError::InvalidName));
    assert_eq!(rename_in(&d, "../work", "x"), Err(ProfileError::InvalidName));
    assert_eq!(rename_in(&d, "absent", "x"), Err(ProfileError::NotFound));
    assert_eq!(list_in(&d), ["Home", "work"], "a refusal changes nothing");

    rename_in(&d, "work", "仕事").unwrap();
    assert_eq!(list_in(&d), ["Home", "仕事"]);
    assert_eq!(fs::read_to_string(file_of(&d, "仕事")).unwrap(), text);
    rename_in(&d, "Home", "HOME").unwrap();
    assert_eq!(list_in(&d), ["HOME", "仕事"], "only the case");
}

#[test]
fn the_list_is_the_toml_files_by_name() {
    let d = dir("list");
    for f in ["night.toml", "Day.toml", "notes.txt", ".hidden.toml", "bad:name.toml"] {
        let _ = fs::write(d.join(f), "");
    }
    fs::create_dir_all(d.join("dir.toml")).unwrap();
    assert_eq!(list_in(&d), ["Day", "night"]);
    assert_eq!(list_in(&d.join("absent")), Vec::<String>::new());
    // Names differing only in case resolve to the existing spelling.
    assert_eq!(existing_spelling(&d, "NIGHT").as_deref(), Some("night"));
    assert_eq!(existing_spelling(&d, "dusk"), None);
}

#[test]
fn at_startup_the_active_profile_is_laid_over_and_a_missing_one_is_dropped() {
    let d = dir("startup");
    fs::write(file_of(&d, "big"), "[appearance]\nfontSize = 30\n").unwrap();

    let mut config = AppConfig { profile: "big".to_string(), ..Default::default() };
    lay_active_over_in(&d, &mut config);
    assert_eq!((config.font_size, config.profile.as_str()), (30, "big"));

    let mut gone = AppConfig { profile: "gone".to_string(), font_size: 17, ..Default::default() };
    lay_active_over_in(&d, &mut gone);
    assert_eq!((gone.font_size, gone.profile.as_str()), (17, ""));
}

#[test]
fn the_old_folder_moves_into_the_space_without_overwriting() {
    let argo = dir("migrate");
    let old = argo.join("profiles");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("Night.toml"), "[appearance]\nfontSize = 18\n").unwrap();
    fs::write(old.join("Day.toml"), "[appearance]\nfontSize = 12\n").unwrap();
    let space = profiles_dir_in(&argo);
    fs::create_dir_all(&space).unwrap();
    fs::write(space.join("DAY.toml"), "[appearance]\nfontSize = 20\n").unwrap();

    assert_eq!(migrate_in(&argo).unwrap(), 1);
    assert_eq!(list_in(&space), vec!["DAY".to_string(), "Night".to_string()]);
    assert_eq!(fs::read_to_string(space.join("DAY.toml")).unwrap(), "[appearance]\nfontSize = 20\n", "kept the one in the space");
    assert_eq!(list_in(&old), vec!["Day".to_string()], "the other stays where it was");
    assert_eq!(migrate_in(&argo).unwrap(), 0, "a second run moves nothing");

    let empty = dir("migrate-empty");
    assert_eq!(migrate_in(&empty).unwrap(), 0);
    assert!(!profiles_dir_in(&empty).exists(), "nothing to move, nothing made");
}

#[test]
fn the_active_profile_follows_its_file() {
    let d = dir("reconcile");
    let mut config = AppConfig::default();
    assert!(reconcile_in(&d, &config).is_none(), "no profile chosen");

    fs::write(d.join("Night.toml"), "[appearance]\nfontSize = 18\n").unwrap();
    config.profile = "night".into();
    let next = reconcile_in(&d, &config).expect("the file differs");
    assert_eq!((next.profile.as_str(), next.font_size), ("Night", 18));
    assert!(reconcile_in(&d, &next).is_none(), "what was just written is not laid again");

    fs::write(d.join("Night.toml"), "[appearance\n").unwrap();
    assert!(reconcile_in(&d, &next).is_none(), "half written: left alone");

    fs::remove_file(d.join("Night.toml")).unwrap();
    let gone = reconcile_in(&d, &next).expect("the file is gone");
    assert_eq!((gone.profile.as_str(), gone.font_size), ("", 18), "back to Default, the look stays");
}

