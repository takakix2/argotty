use super::*;
use std::cell::RefCell;
use std::collections::BTreeSet;

/// A fake process table: `on_term` says what a pid does when asked to go (`None` = ignore it;
/// `Some(new)` = go, and the window starts `new` meanwhile — 0 for none).
struct World {
    live: RefCell<BTreeSet<u32>>,
    on_term: fn(u32) -> Option<u32>,
    sent: RefCell<Vec<(u32, i32)>>,
}

impl World {
    fn new(start: &[u32], on_term: fn(u32) -> Option<u32>) -> Self {
        World {
            live: RefCell::new(start.iter().copied().collect()),
            on_term,
            sent: RefCell::new(Vec::new()),
        }
    }
    fn run(&self, rounds: u32) -> HelpersEnded {
        end_helpers_with(
            &mut || self.live.borrow().iter().copied().collect(),
            &mut |pids, sig| {
                for &p in pids {
                    self.sent.borrow_mut().push((p, sig));
                    if sig == SIGKILL {
                        self.live.borrow_mut().remove(&p);
                    } else if let Some(new) = (self.on_term)(p) {
                        self.live.borrow_mut().remove(&p);
                        if new != 0 {
                            self.live.borrow_mut().insert(new);
                        }
                    }
                }
            },
            &|p| self.live.borrow().contains(&p),
            &|| {},
            3,
            rounds,
        )
    }
}

/// A helper started while the first ones go is not on the first list. Looking again
/// ends it too, so nothing outlives the app.
#[test]
fn a_helper_started_while_the_others_go_is_ended_too() {
    let world = World::new(&[10, 11], |p| Some(if p == 10 { 12 } else { 0 }));
    let report = world.run(HELPERS_ROUNDS);
    assert_eq!(
        report,
        HelpersEnded {
            found: 3,
            killed: 0,
            rounds: 2,
            left: 0
        }
    );
    assert!(world.sent.borrow().contains(&(12, SIGTERM)));
}

/// The control: looking only once leaves the new helper behind.
#[test]
fn looking_only_once_leaves_the_new_helper_behind() {
    let world = World::new(&[10, 11], |p| Some(if p == 10 { 12 } else { 0 }));
    assert_eq!(world.run(1).left, 1);
}

#[test]
fn a_helper_that_ignores_sigterm_is_killed_and_gone() {
    let world = World::new(&[20], |_| None);
    let report = world.run(HELPERS_ROUNDS);
    assert_eq!(
        report,
        HelpersEnded {
            found: 1,
            killed: 1,
            rounds: 1,
            left: 0
        }
    );
}

/// A zombie is not alive: it does not keep the loop going (it would spin until the limit).
#[test]
fn nothing_alive_means_nothing_to_do() {
    let world = World::new(&[], |_| None);
    assert_eq!(world.run(HELPERS_ROUNDS), HelpersEnded::default());
    let report = end_helpers_with(
        &mut || vec![30],
        &mut |_, _| {},
        &|_| false,
        &|| {},
        3,
        HELPERS_ROUNDS,
    );
    assert_eq!(report, HelpersEnded::default());
}

const MOUNT: &str = "/tmp/.mount_ArgottAbc";

fn table(pairs: &[(&str, String)]) -> Vec<(OsString, OsString)> {
    pairs
        .iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)))
        .collect()
}

/// What `AppRun` hands the app (the variables it sets, shortened), on top of the
/// person's own CUDA path and environment.
fn inside_appimage() -> Vec<(OsString, OsString)> {
    table(&[
        ("APPIMAGE", "/home/u/Argotty.AppImage".into()),
        ("APPDIR", MOUNT.into()),
        ("ARGV0", "./Argotty.AppImage".into()),
        ("OWD", "/home/u/dev".into()),
        ("PWD", format!("{MOUNT}/usr")),
        (
            "PATH",
            format!("{MOUNT}/usr/bin/:{MOUNT}/usr/sbin/:/usr/local/bin:/usr/bin"),
        ),
        (
            "LD_LIBRARY_PATH",
            format!("{MOUNT}/usr/lib/:{MOUNT}/usr/lib/x86_64-linux-gnu/:/usr/local/cuda/lib64"),
        ),
        ("XDG_DATA_DIRS", format!("{MOUNT}/usr/share/:/usr/share")),
        ("GTK_PATH", format!("{MOUNT}//usr/lib/gtk-3.0")),
        (
            "GSETTINGS_SCHEMA_DIR",
            format!("{MOUNT}/usr/share/glib-2.0/schemas/:{MOUNT}//usr/share/glib-2.0/schemas"),
        ),
        ("PYTHONHOME", format!("{MOUNT}/usr/")),
        ("PYTHONPATH", format!("{MOUNT}/usr/share/pyshared/:")),
        ("PYTHONDONTWRITEBYTECODE", "1".into()),
        ("GTK_THEME", "Adwaita".into()),
        ("HOME", "/home/u".into()),
        ("GTK_IM_MODULE", "fcitx5".into()),
    ])
}

/// AppImage is Linux only, so the fixtures use `:` (Windows `split_paths` splits on `;`).
#[cfg(unix)]
#[test]
fn inside_an_appimage_everything_pointing_into_the_mount_goes_and_the_persons_entries_stay() {
    let env = host_environment(inside_appimage());
    assert_eq!(
        env.value("PATH"),
        Some(OsStr::new("/usr/local/bin:/usr/bin"))
    );
    assert_eq!(
        env.value("LD_LIBRARY_PATH"),
        Some(OsStr::new("/usr/local/cuda/lib64"))
    );
    assert_eq!(env.value("XDG_DATA_DIRS"), Some(OsStr::new("/usr/share")));
    let mut unset = env.unset.clone();
    unset.sort();
    assert_eq!(
        unset,
        [
            "APPDIR",
            "APPIMAGE",
            "ARGV0",
            "GSETTINGS_SCHEMA_DIR",
            "GTK_PATH",
            "GTK_THEME",
            "OWD",
            "PWD",
            "PYTHONDONTWRITEBYTECODE",
            "PYTHONHOME",
            "PYTHONPATH",
        ]
    );
    assert!(
        env.value("HOME").is_none() && env.value("GTK_IM_MODULE").is_none(),
        "the host's own stay"
    );
}

#[test]
fn outside_an_appimage_nothing_changes_not_even_ld_library_path() {
    let env = host_environment(table(&[
        ("LD_LIBRARY_PATH", "/usr/local/cuda/lib64".into()),
        ("GTK_THEME", "Adwaita:dark".into()),
        ("OWD", "/somewhere".into()),
        ("PATH", "/usr/bin".into()),
    ]));
    assert_eq!(env, HostEnv::default());
}

#[test]
fn a_similar_name_is_not_the_mount() {
    let env = host_environment(table(&[
        ("APPIMAGE", "/a.AppImage".into()),
        ("APPDIR", MOUNT.into()),
        ("PATH", format!("{MOUNT}4/usr/bin:/usr/bin")),
    ]));
    assert_eq!(
        env.value("PATH"),
        None,
        "nothing of the mount in it, so nothing to change"
    );
}

#[test]
fn path_is_thinned_but_never_removed() {
    let env = host_environment(table(&[
        ("APPIMAGE", "/a.AppImage".into()),
        ("APPDIR", MOUNT.into()),
        ("PATH", format!("{MOUNT}/usr/bin")),
    ]));
    assert_eq!(env.value("PATH"), Some(OsStr::new("")));
    assert!(!env.unset.contains(&"PATH".to_string()));
}

#[test]
fn without_appdir_only_the_known_names_go() {
    let env = host_environment(table(&[
        ("APPIMAGE", "/a.AppImage".into()),
        ("LD_LIBRARY_PATH", "/somewhere/usr/lib".into()),
    ]));
    assert_eq!(env.unset, ["APPIMAGE"]);
    assert!(env.set.is_empty());
}

#[test]
fn inside_an_appimage_the_launch_dir_is_where_the_person_started_it() {
    let current = Some(PathBuf::from(format!("{MOUNT}/usr")));
    assert_eq!(
        launch_dir(inside_appimage(), current.clone()),
        Some(PathBuf::from("/home/u/dev"))
    );
    // No OWD: not the mount either (the caller falls back to home).
    let no_owd = table(&[("APPIMAGE", "/a.AppImage".into())]);
    assert_eq!(launch_dir(no_owd, current), None);
}

/// What `xdg-open` and anything it starts are given (the same changes as a pane's shell).
#[cfg(unix)]
#[test]
fn an_app_started_for_a_link_does_not_get_the_mount() {
    // Starting a child reads the process environment, which other tests rewrite.
    let _serial = crate::TEST_ENV_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let env = host_environment(inside_appimage());
    let script = "printf '[%s][%s][%s]' \"${PYTHONHOME-unset}\" \"$LD_LIBRARY_PATH\" \"${APPDIR-unset}\"";
    // `/bin/sh` by path: after the change PATH is `/usr/local/bin:/usr/bin`, which has no `sh` on macOS.
    let mut command = std::process::Command::new("/bin/sh");
    command
        .args(["-c", script])
        .env("PYTHONHOME", format!("{MOUNT}/usr/"))
        .env(
            "LD_LIBRARY_PATH",
            format!("{MOUNT}/usr/lib/:/usr/local/cuda/lib64"),
        )
        .env("APPDIR", MOUNT);
    // Control: as the plugin would start it, the child gets the mount.
    let before = command.output().expect("sh");
    assert_eq!(
        String::from_utf8_lossy(&before.stdout),
        format!("[{MOUNT}/usr/][{MOUNT}/usr/lib/:/usr/local/cuda/lib64][{MOUNT}]")
    );
    apply(&env, &mut command);
    let after = command.output().expect("sh");
    assert_eq!(
        String::from_utf8_lossy(&after.stdout),
        "[unset][/usr/local/cuda/lib64][unset]"
    );
}

#[test]
fn reads_the_parent_and_name_even_when_the_name_has_spaces_and_parentheses() {
    assert_eq!(
        parse_stat("4242 (WebKitWebProcess) S 4000 1 2 3"),
        Some((4000, "WebKitWebProcess".into()))
    );
    assert_eq!(
        parse_stat("7 (a (b) c) R 1 7 7"),
        Some((1, "a (b) c".into()))
    );
    assert_eq!(parse_stat("garbage"), None);
}

/// A pane's shell (or anything started on purpose) is not a WebKit helper.
#[cfg(target_os = "linux")]
#[test]
fn a_child_started_on_purpose_is_left_alone() {
    let mut child = {
        // Starting a child reads the process environment, which other tests rewrite.
        let _serial = crate::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        std::process::Command::new("sleep")
            .arg("5")
            .spawn()
            .unwrap()
    };
    let found = webkit_descendants(std::process::id());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(!found.contains(&child.id()));
}

#[test]
fn outside_an_appimage_the_launch_dir_is_the_current_one() {
    let current = Some(PathBuf::from("/home/u/proj"));
    assert_eq!(
        launch_dir(table(&[("OWD", "/x".into())]), current.clone()),
        current
    );
}
