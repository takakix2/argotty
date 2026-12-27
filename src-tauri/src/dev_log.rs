//! The page's warnings and errors, printed where `bun tauri dev` prints (`src/devLog.ts`).
//!
//! The WebKitGTK window has no console one can read from the terminal, and the space tab's sync reports its
//! failures only with `console.warn`. Debug builds only: the page side is behind `import.meta.env.DEV` (and
//! `scripts/verify-dist.mjs` refuses a bundle that carries it), and a release build prints nothing even if
//! called.

#[tauri::command]
pub fn argotty_dev_log(level: String, text: String) {
    if cfg!(debug_assertions) {
        eprintln!("[page {level}] {text}");
    }
}
