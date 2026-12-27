//! Checks that `.cargo/config.toml` is actually in effect.
//!
//! cargo looks for it in the working directory and its ancestors, not next to the manifest. If tests are
//! run from somewhere else, they silently use the real `$HOME`; this test makes that fail.
//!
//! It checks that `HOME` is under this crate's `target/`, not merely that it differs from the real one,
//! which a broken `HOME` would also pass. A failure means the tests were run the wrong way, for example
//! with `--manifest-path` from inside another repository.

/// The redirect target is here: under this crate's `target/`.
fn target_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target")
}

const HOW_TO_FIX: &str = "\n\
    cargo looks for `.cargo/config.toml` in the cwd and its ancestors (not next to the manifest),\n\
    so run from inside this repository:\n\
    \n\
    \x20   cd ~/dev/argotty && cargo test --manifest-path src-tauri/Cargo.toml\n\
    \x20   (or: cd src-tauri && cargo test)\n\
    \n\
    With `--manifest-path` from another repository's cwd, that repository's config is found,\n\
    and the tests then read and write your real home directory.";

/// Is the `HOME` redirect in effect?
///
/// Without it, tests that use `$HOME` read and write the developer's real home directory.
#[test]
fn home_points_into_this_crates_target_dir() {
    let home = std::env::var("HOME").expect(
        "`HOME` is not set. The `[env]` of `.cargo/config.toml` is probably not being read.",
    );
    let home = std::path::PathBuf::from(home);
    assert!(
        home.starts_with(target_dir()),
        "`HOME` does not point at the test home, so the tests would write to your real home directory.\n\
         \x20\x20 actual `HOME`: {}\n\
         \x20\x20 expected prefix: {}\n{HOW_TO_FIX}",
        home.display(),
        target_dir().display(),
    );
}


/// "Pointing at" and "existing" are different facts.
///
/// The test above only measures where `HOME` points. `.cargo/config.toml` sets the redirect but does not
/// create the directory, so a test that needs `$HOME` to exist (e.g. one that `chdir`s there) fails with
/// `NotFound` after `cargo clean` removes `target/`.
///
/// This exists to name the cause, not to fix it: the failure otherwise shows up as an unrelated assertion.
///
/// Do not `create_dir_all` here: that would make the test a no-op that fixes what it measures, and nobody
/// would notice when `build.rs` stops working. Creating it is `build.rs`'s job; naming it is this test's.
///
/// A failure does not mean something is broken: `mkdir` or a rebuild turns it green.
#[test]
fn the_home_it_points_at_actually_exists() {
    let home = std::env::var("HOME").expect(
        "`HOME` is not set. The `[env]` of `.cargo/config.toml` is probably not being read.",
    );
    let home = std::path::PathBuf::from(home);
    assert!(
        home.is_dir(),
        "the test `HOME` does not exist, so tests that read `$HOME` fail with `NotFound`.\n\
         \x20\x20 path: {}\n\
         \n\
         \x20  To fix (either one):\n\
         \x20     mkdir -p {}\n\
         \x20     cargo clean && cargo test    # build.rs creates it again\n\
         \n\
         \x20  build.rs does not run again when only `test-home` is deleted: this crate emits\n\
         \x20     `cargo:rerun-if-env-changed`, which turns off cargo's default of running it\n\
         \x20     again when the package changes (see the comment in build.rs).",
        home.display(),
        home.display(),
    );
}
