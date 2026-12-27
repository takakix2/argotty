fn main() {
    // The `beta_expiry` cfg is enabled by the environment variable ARGO_BETA_EXPIRY=1.
    //
    // Default (unset) is off: a release build never has an expiry.
    println!("cargo:rustc-check-cfg=cfg(beta_expiry)");
    println!("cargo:rerun-if-env-changed=ARGO_BETA_EXPIRY");
    // Test-only override of the period (read by option_env! in valid_secs, src/beta_expiry.rs).
    println!("cargo:rerun-if-env-changed=ARGO_BETA_EXPIRY_SECS");
    // Bake in the build time (Unix seconds), used to identify a build in About and, for beta_expiry, as
    // the start of the 180 days. The build time is the same on every OS, automatic and unique.
    //
    // Printing any `cargo:rerun-if-*` line turns off cargo's default "rerun when the package changes".
    // So this script runs again only when the watched variables change, and the epoch can otherwise be
    // stale. Pointing `rerun-if-changed` at a missing path would rerun it every time, but then every
    // build recompiles and relinks tauri-app, which makes `tauri dev` slow. Instead the value can be
    // passed in as `ARGO_BUILD_EPOCH`, which is watched: it reruns when the value changes and not
    // otherwise.
    println!("cargo:rerun-if-env-changed=ARGO_BUILD_EPOCH");
    let epoch = std::env::var("ARGO_BUILD_EPOCH")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs())
        });
    println!("cargo:rustc-env=ARGO_BUILD_EPOCH={epoch}");

    // ── Create the throwaway `HOME` for tests ────────────────────────
    //
    // `.cargo/config.toml` points `HOME` at `src-tauri/target/test-home`, but cargo does not create
    // that directory, and `cargo clean` removes it with `target/`. Tests that use `$HOME` would then
    // fail in ways that do not point at the cause. It is created here because cargo always runs this.
    //
    // Not watertight: since `rerun-if-env-changed` is printed (see above), deleting only `test-home` by
    // hand does not rerun this script (deleting all of `target/` rebuilds everything, so `cargo clean` is
    // covered). `tests/the_env_redirects_are_in_effect.rs` catches the remaining gap.
    // Do not watch a missing path to force reruns: every build would relink tauri-app.
    match std::env::var("CARGO_MANIFEST_DIR") {
        Ok(dir) => {
            let test_home = std::path::Path::new(&dir).join("target").join("test-home");
            if let Err(e) = std::fs::create_dir_all(&test_home) {
                // Do not fail here: this serves the tests and is no reason to fail a release build.
                println!(
                    "cargo:warning=could not create test-home ({}): {e}",
                    test_home.display()
                );
            }
        }
        Err(e) => println!("cargo:warning=cannot read CARGO_MANIFEST_DIR: {e}"),
    }

    if std::env::var_os("ARGO_BETA_EXPIRY").is_some() {
        println!("cargo:rustc-cfg=beta_expiry");
    }
    tauri_build::build()
}
