use super::*;

fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("argotty-ui-state-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn the_first_run_opens_the_board_and_only_the_first() {
    let d = dir("first-run");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    assert!(open_board_on_first_run_in(&state, Some(&config)));
    assert!(load_in(&state, Some(&config)).board_open);
    // The next start has a state file: do not override someone who keeps the board closed.
    save_in(&state, &UiState::default());
    assert!(!open_board_on_first_run_in(&state, Some(&config)));
    assert!(!load_in(&state, Some(&config)).board_open);
}

#[test]
fn a_machine_that_already_has_a_config_is_not_a_first_run() {
    let d = dir("not-first-run");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    fs::write(&config, "fontSize = 14\n").unwrap();
    assert!(!open_board_on_first_run_in(&state, Some(&config)));
    assert!(!state.exists(), "nothing is written for someone who already uses argotty");
}

#[test]
fn neither_file_means_defaults_and_nothing_is_written() {
    let d = dir("neither");
    let state = d.join("state.toml");
    assert_eq!(load_in(&state, Some(&d.join("config.toml"))), UiState::default());
    assert!(!state.exists());
}

#[test]
fn the_first_load_carries_the_board_over_from_config_and_writes_state() {
    let d = dir("carry");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    fs::write(&config, "fontSize = 14\nboardOpen = true\nboardWidth = 512\n").unwrap();

    let carried = load_in(&state, Some(&config));
    assert_eq!(carried, UiState { board_open: true, board_width: 512, window: None });

    // The copy is in `state`, so the answer is the same even after `config` loses the two lines.
    fs::write(&config, "fontSize = 14\n").unwrap();
    assert_eq!(load_in(&state, Some(&config)), carried);
}

#[test]
fn one_carried_field_takes_the_default_for_the_other() {
    let d = dir("one");
    let config = d.join("config.toml");
    fs::write(&config, "boardOpen = true\n").unwrap();
    assert_eq!(
        load_in(&d.join("state.toml"), Some(&config)),
        UiState { board_open: true, board_width: 420, window: None }
    );
}

#[test]
fn a_config_without_the_board_fields_carries_nothing() {
    let d = dir("nothing");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    fs::write(&config, "fontSize = 14\n").unwrap();
    assert_eq!(load_in(&state, Some(&config)), UiState::default());
    assert!(!state.exists());
}

#[test]
fn an_existing_state_wins_over_what_config_still_says() {
    let d = dir("wins");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    save_in(&state, &UiState { board_open: false, board_width: 300, window: None });
    fs::write(&config, "boardOpen = true\nboardWidth = 512\n").unwrap();
    assert_eq!(load_in(&state, Some(&config)), UiState { board_open: false, board_width: 300, window: None });
}

#[test]
fn a_broken_state_starts_from_defaults_and_does_not_read_config() {
    let d = dir("broken");
    let (state, config) = (d.join("state.toml"), d.join("config.toml"));
    fs::write(&state, "boardOpen = = true\n").unwrap();
    fs::write(&config, "boardOpen = true\nboardWidth = 512\n").unwrap();
    assert_eq!(load_in(&state, Some(&config)), UiState::default());
}

#[test]
fn what_is_saved_is_what_is_loaded() {
    let d = dir("round");
    let state = d.join("state.toml");
    let value = UiState { board_open: true, board_width: 777, window: None };
    save_in(&state, &value);
    assert_eq!(load_in(&state, None), value);
    // Keys are camelCase (as in `config.toml`).
    assert!(fs::read_to_string(&state).unwrap().contains("boardWidth = 777"));
}

fn size(w: u32, h: u32) -> WindowSize {
    WindowSize { w, h, cols: Some(99), rows: Some(55), pad_w: 0, pad_h: 0 }
}

/// Window size and board do not erase each other: saving the page's `uiState` (board only) keeps
/// the window size.
#[test]
fn the_window_size_and_the_board_do_not_overwrite_each_other() {
    let d = dir("both");
    let state = d.join("state.toml");
    remember_in(&state, Some(size(1210, 1338)));
    save_board_in(&state, &UiState { board_open: true, board_width: 500, window: None });
    assert_eq!(startup_in(&state), Some(size(1210, 1338)));
    remember_in(&state, Some(size(1400, 900)));
    let now = load_in(&state, None);
    assert_eq!((now.board_open, now.board_width), (true, 500));
}

#[test]
fn forgetting_the_window_size_removes_the_line() {
    let d = dir("forget");
    let state = d.join("state.toml");
    remember_in(&state, Some(size(1210, 1338)));
    assert!(fs::read_to_string(&state).unwrap().contains("[window]"));
    remember_in(&state, None);
    assert_eq!(startup_in(&state), None);
    assert!(!fs::read_to_string(&state).unwrap().contains("window"));
}

/// Sizes that are too small (broken or hand-written) are not applied.
#[test]
fn a_size_below_the_minimum_is_ignored() {
    let d = dir("tiny");
    let state = d.join("state.toml");
    fs::write(&state, "[window]\nw = 10\nh = 10\n").unwrap();
    assert_eq!(startup_in(&state), None);
}

/// An older `state.toml` without the window entry still reads.
#[test]
fn a_state_without_the_window_reads_as_none() {
    let d = dir("old");
    let state = d.join("state.toml");
    fs::write(&state, "boardOpen = true\nboardWidth = 300\n").unwrap();
    assert_eq!(load_in(&state, None).window, None);
}

/// The padding is not part of the size the page remembers, so the value in the file survives.
#[test]
fn remembering_a_size_keeps_the_pad() {
    let d = dir("pad");
    let state = d.join("state.toml");
    remember_in(&state, Some(size(1100, 800)));
    remember_pad_in(&state, 52, 52);
    assert!(fs::read_to_string(&state).unwrap().contains("padW = 52"));
    remember_in(&state, Some(size(1200, 900)));
    let w = startup_in(&state).unwrap();
    assert_eq!((w.w, w.h, w.pad_w, w.pad_h), (1200, 900, 52, 52));
}
