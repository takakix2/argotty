use super::*;

fn tmp() -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("argotty-themes-{}-{}", std::process::id(), rand_suffix()));
    fs::create_dir_all(&d).unwrap();
    d
}
fn rand_suffix() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
}

#[test]
fn a_theme_file_becomes_the_ghostty_shape_the_page_reads() {
    let got = theme_toml_to_text(
        r##"
background = "#282a36"
foreground = "#f8f8f2"
cursor-color = "#f8f8f2"
font = 12            # not a colour: ignored

[palette]
red = "#ff5555"
black = "#21222c"
bright-white = "#ffffff"
"##,
    )
    .unwrap();
    assert_eq!(
        got,
        "background = #282a36\nforeground = #f8f8f2\ncursor-color = #f8f8f2\npalette = 0=#21222c\npalette = 1=#ff5555\npalette = 15=#ffffff"
    );
}

// One way to write it: a palette array is not read (which color is which would need counting).
#[test]
fn a_palette_array_is_not_read() {
    assert_eq!(
        theme_toml_to_text("background = \"#000\"\nforeground = \"#fff\"\npalette = [\"#111\", \"#222\"]\n").unwrap(),
        "background = #000\nforeground = #fff"
    );
}

#[test]
fn broken_toml_is_an_error_not_a_guess() {
    assert!(theme_toml_to_text("background = ").is_err());
}

#[test]
fn only_toml_files_are_themes_and_the_name_drops_the_extension() {
    let d = tmp();
    fs::write(d.join("Zenburn.toml"), "background = \"3f3f3f\"\nforeground = \"dcdccc\"\n").unwrap();
    fs::write(d.join("Dracula.toml"), "background = \"#282a36\"\n").unwrap();
    fs::write(d.join("NoExt"), "background = #000\n").unwrap();
    fs::write(d.join("notes.txt"), "x").unwrap();
    fs::write(d.join(".hidden.toml"), "background = \"#000\"").unwrap();
    fs::write(d.join("broken.toml"), "background = ").unwrap();
    fs::create_dir(d.join("subdir.toml")).unwrap();
    fs::write(d.join("huge.toml"), vec![b'#'; (MAX_BYTES + 1) as usize]).unwrap();
    let got = read_themes(&d);
    let names: Vec<&str> = got.iter().map(|t| t.name.as_str()).collect();
    assert_eq!(names, ["Dracula", "Zenburn"]);
    assert_eq!(got[0].text, "background = #282a36");
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn a_missing_dir_is_no_themes() {
    assert!(read_themes(Path::new("/nonexistent/argotty/themes")).is_empty());
}

/// The new location (with `d` as `~/.argo`).
fn new(d: &Path, file: &str) -> PathBuf {
    themes_dir(d).join(file)
}

#[test]
fn the_themes_live_in_the_space_under_the_apps_folder() {
    assert_eq!(themes_dir(Path::new("/h/.argo")), Path::new("/h/.argo/space/argotty/themes"));
}

#[test]
fn the_old_themes_toml_becomes_one_file_per_section_and_is_kept_aside() {
    let d = tmp();
    fs::create_dir_all(themes_dir(&d)).unwrap();
    fs::write(new(&d, "Dracula.toml"), "background = \"#111111\"\n").unwrap();
    fs::write(
        d.join("themes.toml"),
        "[Dracula]\nbackground = \"#000000\"\nforeground = \"#ffffff\"\n\n[Mine]\nbackground = \"#101010\"\nforeground = \"#eeeeee\"\npalette = [\"#000000\", \"#ff0000\"]\n\n[\"a/b\"]\nbackground = \"#000\"\nforeground = \"#fff\"\n",
    )
    .unwrap();
    assert_eq!(migrate(&d).unwrap(), 1);
    // an existing file is not overwritten; a name with a separator is not moved
    assert_eq!(fs::read_to_string(new(&d, "Dracula.toml")).unwrap(), "background = \"#111111\"\n");
    assert_eq!(
        fs::read_to_string(new(&d, "Mine.toml")).unwrap(),
        "background = \"#101010\"\nforeground = \"#eeeeee\"\n\n[palette]\nblack          = \"#000000\"\nred            = \"#ff0000\"\n"
    );
    assert_eq!(
        theme_toml_to_text(&fs::read_to_string(new(&d, "Mine.toml")).unwrap()).unwrap(),
        "background = #101010\nforeground = #eeeeee\npalette = 0=#000000\npalette = 1=#ff0000"
    );
    assert!(!new(&d, "a").exists());
    // the original stays under a new name, so a second run does nothing
    assert!(!d.join("themes.toml").exists());
    assert!(fs::read_to_string(d.join("themes.toml.migrated")).unwrap().contains("[Mine]"));
    assert_eq!(migrate(&d).unwrap(), 0);
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn an_old_ghostty_file_becomes_name_dot_toml_and_the_original_is_kept_aside() {
    let d = tmp();
    let t = d.join("themes");
    fs::create_dir_all(&t).unwrap();
    fs::write(t.join("Dracula"), "# a comment\nbackground = #282a36\nforeground = f8f8f2\npalette = 0=#21222c\npalette = 1=#ff5555\npalette = 3=#f1fa8c\nfont-size = 12\n").unwrap();
    fs::write(t.join("Solarized Dark.toml"), "background = \"#002b36\"\n").unwrap(); // a file in the previous `themes/` location
    assert_eq!(migrate(&d).unwrap(), 2);
    // a `.toml` in the previous location is moved as is
    assert_eq!(fs::read_to_string(new(&d, "Solarized Dark.toml")).unwrap(), "background = \"#002b36\"\n");
    assert!(!t.join("Solarized Dark.toml").exists());
    // a gap (2) keeps the later entry (3); non-color keys are dropped
    assert_eq!(
        theme_toml_to_text(&fs::read_to_string(new(&d, "Dracula.toml")).unwrap()).unwrap(),
        "background = #282a36\nforeground = f8f8f2\npalette = 0=#21222c\npalette = 1=#ff5555\npalette = 3=#f1fa8c"
    );
    assert!(!t.join("Dracula").exists());
    assert!(t.join(".migrated/Dracula").exists()); // the set-aside original stays outside the space
    assert_eq!(read_themes(&themes_dir(&d)).len(), 2);
    assert_eq!(migrate(&d).unwrap(), 0);
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn a_second_old_file_does_not_overwrite_the_first_one_kept_aside() {
    let d = tmp();
    fs::write(d.join("themes.toml.migrated"), "first").unwrap();
    fs::write(d.join("themes.toml"), "[B]\nbackground = \"#000\"\nforeground = \"#fff\"\n").unwrap();
    assert_eq!(migrate(&d).unwrap(), 1);
    assert_eq!(fs::read_to_string(d.join("themes.toml.migrated")).unwrap(), "first");
    assert!(d.join("themes.toml.migrated.1").exists());
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn a_broken_old_themes_toml_is_left_where_it_is() {
    let d = tmp();
    fs::write(d.join("themes.toml"), "[Dracula\nbackground = 1").unwrap();
    assert!(migrate(&d).is_err());
    assert!(d.join("themes.toml").exists());
    assert!(!d.join("themes.toml.migrated").exists());
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn nothing_old_is_nothing_to_do() {
    let d = tmp();
    assert_eq!(migrate(&d).unwrap(), 0);
    assert!(!themes_dir(&d).exists());
    let _ = fs::remove_dir_all(&d);
}

#[test]
fn the_stamp_moves_when_a_theme_file_is_written_added_or_removed() {
    let d = tmp();
    assert_eq!(themes_stamp(&d.join("nope")), "");
    fs::write(d.join("Mine.toml"), "background = \"#000\"\n").unwrap();
    let first = themes_stamp(&d);
    assert_eq!(themes_stamp(&d), first);
    fs::write(d.join("Mine.toml"), "background = \"#000000\"\nforeground = \"#fff\"\n").unwrap();
    let rewritten = themes_stamp(&d);
    assert_ne!(rewritten, first);
    fs::write(d.join("Other.toml"), "x").unwrap();
    assert_ne!(themes_stamp(&d), rewritten);
    fs::remove_file(d.join("Other.toml")).unwrap();
    assert_eq!(themes_stamp(&d), rewritten);
    let _ = fs::remove_dir_all(&d);
}
