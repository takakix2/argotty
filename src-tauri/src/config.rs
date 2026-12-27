// config.rs — ConfigOrchestrator: reads and writes config.toml and hands the settings out.
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use tauri::Emitter;

/// Settings of the terminal emulator (the GUI), platform independent.
/// Shell-specific settings (prompt, aliases, ...) belong to the shell's own startup files, not here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    pub font_size: u32,
    pub font_family: String,
    pub theme: String,
    pub cursor_style: String,
    pub cursor_blink: bool,
    /// `dialect` / `show_extra_keys` / `semi_auto_ssh_restore` are unused here. They are kept because
    /// another app that reads the same `~/.argo/config.toml` requires them: without them it fails to read
    /// the file and falls back to its defaults.
    pub dialect: String,
    pub show_extra_keys: bool,
    /// UI theme of the whole app ("dark", "light", "system").
    /// Falls back to "dark" when an existing config.toml lacks it.
    #[serde(default = "default_ui_theme")]
    pub ui_theme: String,
    #[serde(default)]
    pub semi_auto_ssh_restore: bool,
    /// Shell started on the PTY for a new session (tab / split).
    /// Empty = `$SHELL` (or the OS default).
    /// Non-empty ("zsh", "/usr/bin/fish", ...) = start that one (PATH lookup, absolute paths allowed).
    #[serde(default)]
    pub default_shell: String,
    /// Font family of the UI chrome (tabs, footer, settings).
    /// Falls back to the default stack when an existing config.toml lacks it.
    #[serde(default = "default_ui_font_family")]
    pub ui_font_family: String,
    /// Font size (px) of the UI chrome. The frontend clamps it to 12–16 so the fixed-px chrome
    /// does not break.
    #[serde(default = "default_ui_font_size")]
    pub ui_font_size: u32,
    /// Opacity (0.0–1.0) of the scrim over the terminal background image, for readability:
    /// how much of the theme's background color is laid over the image. No effect without an image.
    #[serde(default = "default_background_dim")]
    pub background_dim: f64,
    /// Blur radius (px) of the terminal background image. 0 = no blur.
    #[serde(default)]
    pub background_blur: f64,
    /// Where a new tab / pane opens: `"home"` (default, `$HOME`) or `"inherit"` (the `PWD` of the tab
    /// that was in view). Terminal emulators commonly make this a setting; neither is the one right
    /// answer. A shell does not move to `$HOME` by itself (login / sshd chdir there), so the starting
    /// directory is the host's responsibility.
    #[serde(default = "default_new_tab_cwd")]
    pub new_tab_cwd: String,
    /// Override of the terminal background color (`#RRGGBB`). Empty = the theme's color (default).
    /// The theme decides foreground, cursor and the 16 ANSI colors; only the background is
    /// overridable. The app chrome still follows `ui_theme`. A background image takes precedence.
    #[serde(default)]
    pub background_color: String,
    /// Photo behind the terminal: a file name in the space's `argotty/backgrounds/`
    /// (`background_images.rs`). Empty = none. Written even when empty (if omitted, "clear" would not
    /// reach the other windows).
    #[serde(default)]
    pub background_image: String,
    // Whether the board is open and how wide it is are state, not settings: `ui_state.rs` (`~/.argo/state.toml`).
    /// Font size of the board alone (CSS px). 0 = follow the UI font (default, `src/boardFont.ts`).
    /// Changed by zooming on the board (Ctrl/Cmd + = / - / 0, or the wheel).
    #[serde(default)]
    pub board_font_size: u32,
    /// Whether to show the footer (pane number, shell, foreground process); toggled from the menu
    /// (`src/panes.ts`). Defaults to shown, so it does not vanish for a `config.toml` without the key.
    #[serde(default = "default_footer_visible")]
    pub footer_visible: bool,
    /// Copy to the clipboard when a selection is made (`src/copyOnSelect.ts`). Defaults to on, also for a config without the key.
    #[serde(default = "default_copy_on_select")]
    pub copy_on_select: bool,
    /// Show the active pane's git state (branch, ahead / behind, change count) in the footer
    /// (`src/gitStatus.ts`). Defaults to shown, also for a config without the key.
    #[serde(default = "default_footer_git")]
    pub footer_git: bool,
    /// Show the intro (name, version, main keys, tips) when your own section of the board is empty
    /// (`src/boardIntro.ts`), like vim's `:intro`. Defaults to shown, also for a config without the key.
    #[serde(default = "default_board_intro")]
    pub board_intro: bool,
    /// Command run for the board's issue tab (`src-tauri/src/git_view.rs`). `{owner}` / `{repo}` come from origin.
    /// Empty = `gh issue list` only when origin is GitHub. The settings screen never writes it (edit by hand).
    #[serde(default)]
    pub issues_command: String,
    /// Web address opened when an issue is clicked (`{owner}` / `{repo}` / `{n}`, `issue_url` in `git_view.rs`).
    /// Empty = derived from origin (https address or GitHub). The web address of an ssh alias cannot be
    /// derived, so write it here. Edited by hand only.
    #[serde(default)]
    pub issues_url: String,
    /// Line height (xterm `lineHeight`, 1.0–2.0, `src/termMetrics.ts`). Defaults to 1.0, so a config without the key looks as before.
    #[serde(default = "default_line_height")]
    pub line_height: f64,
    /// Scrollback lines (xterm `scrollback`; the choices are in `termMetrics.ts`). Default 10,000.
    #[serde(default = "default_scrollback")]
    pub scrollback: u32,
    /// Shape of the progress line (`ghostty` / `material` / `bar` / `flow`, `src/progressRules.ts`). Default `ghostty`.
    #[serde(default = "default_progress_style")]
    pub progress_style: String,
    /// Color of the progress line (`blue` / `red` / `accent`). Default `blue`.
    #[serde(default = "default_progress_color")]
    pub progress_color: String,
    /// Whether to use a screen effect (`src/effectRules.ts`). Off by default. Its look is `effect` below.
    #[serde(default)]
    pub effect_enabled: bool,
    /// Look of the screen effect: `"scanlines"` / `"phosphor-green"` / `"phosphor-amber"` / a name added
    /// by a plugin (`"crt"` is a plugin too). `""` = none chosen yet.
    /// Kept when switched off, so turning it on again restores the previous look.
    /// Written even when empty (no `skip_serializing_if`): this struct is also sent to the windows as is,
    /// and the receiver (`Object.assign` in `configBus.ts`) keeps the previous value for a missing field,
    /// so turning the effect off in the settings window would not reach the terminal windows.
    #[serde(default)]
    pub effect: String,
    /// Whether to use a live backdrop (an animation behind the text, `src/backdrop.ts`). Off by default.
    /// Its look is `backdrop`. Separate from the screen effect switch (`effect_enabled`).
    /// Configs older than this field lack it: then it is on if `backdrop` is non-empty ([`fill_backdrop_switch`]).
    #[serde(default)]
    pub backdrop_enabled: bool,
    /// Look of the live backdrop: `"sakura"`. `""` = none chosen yet (turning the switch on picks the first).
    /// Kept when switched off (like `effect`).
    /// Written even when empty, like `effect` (no `skip_serializing_if`).
    #[serde(default)]
    pub backdrop: String,
    /// Whether plugins (`plugins.rs`) are loaded. Off by default: a plugin can do anything to Argotty and the shell.
    #[serde(default)]
    pub plugins_enabled: bool,
    /// Names of the enabled plugins (`~/.argo/plugins/<name>/`). Read only while `plugins_enabled` is set.
    #[serde(default)]
    pub plugins: Vec<String>,
    /// Name of the selected profile (`profiles.rs`). Empty = none.
    /// Only commands such as `switch_profile` change it; the value the page sends on save is ignored
    /// (`save`). Written even when empty (as `effect`: if omitted, going back to "default" would not
    /// reach the other windows).
    #[serde(default)]
    pub profile: String,
    /// Key binding overrides (`[keybind]`: action → "ctrl+shift+f", "" unbinds; `src/keymap.ts`). Empty by default.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")] // omit the whole section when empty
    pub keybind: std::collections::BTreeMap<String, String>,
}

fn default_line_height() -> f64 {
    1.0
}

fn default_progress_style() -> String {
    "ghostty".to_string()
}

fn default_progress_color() -> String {
    "blue".to_string()
}

fn default_scrollback() -> u32 {
    10_000
}

fn default_copy_on_select() -> bool {
    true
}

fn default_board_intro() -> bool {
    true
}

fn default_footer_git() -> bool {
    true
}

fn default_footer_visible() -> bool {
    true
}

fn default_background_dim() -> f64 {
    0.5
}

fn default_new_tab_cwd() -> String {
    "home".to_string()
}

fn default_ui_theme() -> String {
    "dark".to_string()
}

fn default_ui_font_family() -> String {
    "\"Sarasa Term J\", ui-monospace, SFMono-Regular, \"SF Mono\", Menlo, Consolas, monospace"
        .to_string()
}

fn default_ui_font_size() -> u32 {
    14
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            // Keep equal to the frontend's `FIRST_RUN_FONT_SIZE` (`src/themes.ts`); tested by `fontDefault.test.ts`.
            font_size: 14,
            font_family:
                "\"Sarasa Term J\", ui-monospace, SFMono-Regular, \"SF Mono\", Menlo, Consolas, monospace"
                    .to_string(),
            theme: "lethe".to_string(),
            cursor_style: "block".to_string(),
            cursor_blink: true,
            dialect: "bash".to_string(),
            show_extra_keys: true,
            ui_theme: "dark".to_string(),
            semi_auto_ssh_restore: false,
            default_shell: String::new(),
            ui_font_family: default_ui_font_family(),
            ui_font_size: default_ui_font_size(),
            background_dim: default_background_dim(),
            background_blur: 0.0,
            new_tab_cwd: default_new_tab_cwd(),
            background_color: String::new(), // empty = the theme's background
            background_image: String::new(),
            board_font_size: 0,
            footer_visible: default_footer_visible(),
            copy_on_select: default_copy_on_select(),
            footer_git: default_footer_git(),
            board_intro: default_board_intro(),
            issues_command: String::new(),
            issues_url: String::new(),
            line_height: default_line_height(),
            scrollback: default_scrollback(),
            progress_style: default_progress_style(),
            progress_color: default_progress_color(),
            effect_enabled: false,
            effect: String::new(),
            backdrop_enabled: false,
            backdrop: String::new(),
            plugins_enabled: false,
            plugins: Vec::new(),
            profile: String::new(),
            keybind: Default::default(),
        }
    }
}

/// The app's settings directory `~/.argo/`, created if missing.
///
/// Not the daemon's home `~/.berth/`: that belongs to berthd / berth, and the two products must not
/// share a directory.
pub(crate) fn argo_config_dir() -> Option<PathBuf> {
    let dir = home_dir()?.join(".argo");
    let _ = fs::create_dir_all(&dir);
    Some(dir)
}

/// `~/.hsh/`, where the settings used to live (read only for migration; never created).
fn legacy_hsh_dir() -> Option<PathBuf> {
    Some(home_dir()?.join(".hsh"))
}

/// The home directory (`$HOME`); asks the OS (`dirs::home_dir`) when unset.
/// A GUI launch on Windows (installer, Explorer) has no `HOME` (only `USERPROFILE`): looking at `HOME`
/// alone would lose `~/.argo/`, and settings and the board could not be read or written
/// (`bun tauri dev` inherits the shell's `HOME`, so it does not happen there).
pub(crate) fn home_dir() -> Option<PathBuf> {
    home_from(std::env::var_os("HOME"), dirs::home_dir)
}

fn home_from(home: Option<std::ffi::OsString>, ask_the_os: impl FnOnce() -> Option<PathBuf>) -> Option<PathBuf> {
    home.filter(|h| !h.is_empty()).map(PathBuf::from).or_else(ask_the_os)
}

/// Path of `~/.argo/config.toml`, the canonical settings file. TOML because it is edited by hand.
pub fn config_path() -> Option<PathBuf> {
    argo_config_dir().map(|d| d.join("config.toml"))
}

/// Loads the settings from disk. Migration chain (the new location wins, old ones are only read):
/// 1) `~/.argo/config.toml` if present.
/// 2) else the old `~/.hsh/terminal.toml`, migrated.
/// 3) else the older `~/.hsh/terminal.json`, migrated.
/// 4) else (none, or all broken) the defaults; no file is written.
///
/// `~/.berth/config.toml` is not read: it is the berth CLI's own settings file.
///
/// Old files are not deleted (safe and idempotent).
///
/// A broken TOML falls through to the next step silently (`if let Ok(..)`).
fn load_from_file() -> AppConfig {
    load_from_file_in(config_path(), legacy_hsh_dir())
}

/// The body of [`load_from_file`] with the paths as arguments, so tests can exercise the migration
/// without touching the real home.
fn load_from_file_in(primary: Option<PathBuf>, legacy: Option<PathBuf>) -> AppConfig {
    // 1) New location.
    if let Some(path) = &primary {
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(mut config) = toml::from_str(&text) {
                fill_backdrop_switch(&text, &mut config);
                return config;
            }
        }
    }
    // 2) / 3) One-time migration from the old ~/.hsh/ (terminal.toml, then terminal.json).
    if let Some(dir) = legacy {
        if let Ok(text) = fs::read_to_string(dir.join("terminal.toml")) {
            if let Ok(config) = toml::from_str::<AppConfig>(&text) {
                migrate_into(primary.as_deref(), &config);
                return config;
            }
        }
        if let Ok(text) = fs::read_to_string(dir.join("terminal.json")) {
            if let Ok(config) = serde_json::from_str::<AppConfig>(&text) {
                migrate_into(primary.as_deref(), &config);
                return config;
            }
        }
    }
    AppConfig::default()
}

/// A config without `backdropEnabled` (written before the switch existed) counts as on when `backdrop`
/// is non-empty, so someone who had chosen a backdrop does not lose it on update. A present field (even
/// `false`) is left alone. The next save writes the field, so this applies once.
pub(crate) fn fill_backdrop_switch(text: &str, config: &mut AppConfig) {
    let has_switch = toml::from_str::<toml::Table>(text).is_ok_and(|t| t.contains_key("backdropEnabled"));
    if !has_switch {
        config.backdrop_enabled = !config.backdrop.is_empty();
    }
}

/// Writes the migrated settings to `primary`. The destination comes from the argument: rebuilding it from
/// `$HOME` would make tests that pass paths write the real `~/.argo`.
fn migrate_into(primary: Option<&std::path::Path>, config: &AppConfig) {
    let Some(primary) = primary else { return };
    save_to_file_at(primary, config);
}

/// Writes the settings to the file (`~/.argo/config.toml`).
fn save_to_file(config: &AppConfig) {
    if let Some(path) = config_path() {
        save_to_file_at(&path, config);
    }
}

/// Writes the settings to `path`, creating the parent directory (in production `argo_config_dir` does, but an argument path cannot rely on it).
fn save_to_file_at(path: &std::path::Path, config: &AppConfig) {
    match toml::to_string_pretty(config) {
        Ok(text) => {
            if let Some(parent) = path.parent() {
                let _ = fs::create_dir_all(parent);
            }
            // Replace atomically. With truncate+write, a crash mid-write would leave an empty
            // config.toml and the next start would silently reset to defaults. `atomic_io` also
            // follows symlinks and preserves the mode.
            if let Err(e) = crate::atomic_io::write_atomic(path, text.as_bytes()) {
                eprintln!("[config] Failed to write {}: {}", path.display(), e);
            }
        }
        Err(e) => {
            eprintln!("[config] Failed to serialize config: {}", e);
        }
    }
}

// ────────────────────────────────────────────────────
// ConfigOrchestrator
// ────────────────────────────────────────────────────

/// Owns reading and writing the settings (`config.toml`).
///
/// - `get()`  … the current value in memory
/// - `save()` … writes the file and updates memory
///
/// Distributing is not done here: the `save_app_config` command emits `config-changed`, and each
/// window subscribes and applies it.
#[derive(Clone)]
pub struct ConfigOrchestrator {
    config: Arc<RwLock<AppConfig>>,
}

impl ConfigOrchestrator {
    /// Loads `config.toml`. The frontend asks for it at startup (`load_app_config`), so nothing is pushed.
    pub fn new() -> Self {
        Self {
            config: Arc::new(RwLock::new({
                let mut config = load_from_file();
                crate::profiles::lay_active_over(&mut config);
                config
            })),
        }
    }

    /// The current settings in memory.
    pub fn get(&self) -> AppConfig {
        self.config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Updates the settings and saves them to the file.
    ///
    /// Distributing is the caller's job (`save_app_config` emits `config-changed`).
    ///
    /// The selected profile is not changed (the page's copy may be stale). The appearance is also
    /// mirrored into that profile.
    pub fn save(&self, mut new_config: AppConfig) {
        new_config.profile = self.get().profile;
        self.replace(new_config);
    }

    /// Like [`save`](Self::save) but takes `new_config.profile` as is (selecting, creating or deleting a profile).
    pub fn replace(&self, new_config: AppConfig) {
        let new_config = keep_file_owned_fields(new_config, &load_from_file());
        save_to_file(&new_config);
        crate::profiles::mirror(&new_config);
        let mut cfg = self
            .config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *cfg = new_config;
    }
}

/// For fields that are only written by hand (no control on screen), the file's current contents win.
///
/// A running window holds the whole config it read at startup and writes it back on every save, so a
/// `[keybind]` removed by hand would come back from the stale copy in memory. Fields changeable on
/// screen take memory's value; `keybind` cannot be changed there, so saving takes the one on disk.
fn keep_file_owned_fields(mut new_config: AppConfig, on_disk: &AppConfig) -> AppConfig {
    new_config.keybind = on_disk.keybind.clone();
    // The issue command is also written by hand only. The frontend does not know the field, so saving as is would blank it.
    new_config.issues_command = on_disk.issues_command.clone();
    new_config.issues_url = on_disk.issues_url.clone();
    new_config
}

// ────────────────────────────────────────────────────
// Tauri Commands
// ────────────────────────────────────────────────────

#[tauri::command]
pub fn load_app_config(orchestrator: tauri::State<ConfigOrchestrator>) -> AppConfig {
    orchestrator.get()
}

/// Sends the changed settings to every window except the one that changed them.
///
/// The caller has already applied them synchronously; echoing back would apply twice (wasteful while
/// dragging). "Save, then other windows subscribe and apply" has the same shape with one window or many
/// (settings live in a separate window).
pub(crate) fn emit_to_others<S: Serialize + Clone>(app: &tauri::AppHandle, src: &str, event: &str, payload: S) {
    let src = src.to_string();
    let _ = app.emit_filter(event, payload, move |target| match target {
        tauri::EventTarget::WebviewWindow { label } => *label != src,
        _ => false,
    });
}

/// Persists the settings and sends them to the other windows.
#[tauri::command]
pub fn save_app_config(
    window: tauri::Window,
    app: tauri::AppHandle,
    config: AppConfig,
    orchestrator: tauri::State<ConfigOrchestrator>,
) {
    orchestrator.save(config.clone());
    apply_webview_background(&app, &config.ui_theme);
    // Send the value after saving (`keybind` has been replaced by the disk's, see keep_file_owned_fields).
    emit_to_others(&app, window.label(), "config-changed", orchestrator.get());
}

/// Matches the WebView's underlay to the current theme's color.
///
/// This can only paint after creation, so it is too late for the very first frame (wry:
/// `the webview background color may also applied too late`). The first color can only be static, so
/// `backgroundColor` in `tauri.conf.json` does it with the default (dark) theme. This function matters
/// when the underlay shows later: overscroll bounce, repaint.
/// So light-theme users see a dark plate for an instant at startup (better than a white flash).
pub fn apply_webview_background(app: &tauri::AppHandle, ui_theme: &str) {
    use tauri::Manager;

    // On Linux the window is transparent and the page rounds the corners (`tauri.linux.conf.json` / `src/roundedCorners.ts`).
    // Painting an opaque underlay leaves black outside the rounded corners, so don't (body carries the color).
    if cfg!(target_os = "linux") {
        let _ = (app, ui_theme);
        return;
    }

    // Keep in step with `--bg-app` in src/styles.css.
    const DARK: tauri::window::Color = tauri::window::Color(0x0a, 0x0a, 0x0b, 0xff);
    const LIGHT: tauri::window::Color = tauri::window::Color(0xf8, 0xfa, 0xfc, 0xff);

    let color = match ui_theme {
        "light" => LIGHT,
        "dark" => DARK,
        // "system": follow the OS. Dark is the default; lighten only when the OS is light.
        _ if os_prefers_light() => LIGHT,
        _ => DARK,
    };

    if let Some(win) = app.get_webview_window("main") {
        // Paint the webview, not the window. WebviewWindow → &Webview via AsRef.
        let webview: &tauri::webview::Webview<_> = win.as_ref();
        let _ = webview.set_background_color(Some(color));
    }
}


fn os_prefers_light() -> bool {
    false
}

/// Sends the settings to the other windows without persisting them.
///
/// Used while a color picker or slider is being dragged: calling `save_app_config` there would write
/// config.toml on every pointermove. It is called only on commit (pointerup / change).
#[tauri::command]
pub fn preview_app_config(window: tauri::Window, app: tauri::AppHandle, config: AppConfig) {
    emit_to_others(&app, window.label(), "config-preview", config);
}

/// Whether the settings file (config.toml) exists; used to detect the first run.
/// When false, the frontend applies an initial font size once and saves it
/// The persisted value wins afterwards.
#[tauri::command]
pub fn config_file_exists() -> bool {
    config_path().map(|p| p.exists()).unwrap_or(false)
}

// ────────────────────────────────────────────────────
// Tests
// ────────────────────────────────────────────────────

#[cfg(test)]
#[path = "config/tests.rs"]
mod tests;
