//! JavaScript plugins: finds `~/.argo/plugins/<name>/` and hands the contents to the page.
//!
//! ```text
//! ~/.argo/plugins/<name>/
//!   plugin.toml   name / description / api
//!   main.js       export default function (argotty) { … }
//! ```
//!
//! A plugin runs inside the terminal window, so it can do anything Argotty and the shell can. Nothing is
//! loaded unless `pluginsEnabled` is on, only this folder is read, and enabling it warns once
//! (`src/pluginPage.ts`). There is no store.
//!
//! Rust finds and reads; the terminal window runs them (`src/pluginLoader.ts`) and reports the results with
//! [`report_plugins`], which the settings window reads with [`list_plugins`].

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

/// The API this version speaks. A plugin whose `api` in `plugin.toml` differs is not loaded.
pub const API_VERSION: u32 = 1;
const MAX_MAIN_BYTES: u64 = 1024 * 1024;
const MAX_PLUGINS: usize = 100;

#[derive(Debug, Deserialize)]
struct Manifest {
    #[serde(default)]
    description: String,
    api: u32,
}

/// One row of the list in settings.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    /// The folder's directory name; this is the name (not written in `plugin.toml`, so the two cannot disagree).
    pub name: String,
    pub description: String,
    /// Why it cannot be read (if set, it cannot be turned on). The page translates the wording.
    pub problem: Option<PluginProblem>,
    /// It failed when run (the message reported by the terminal window, in English).
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginProblem {
    /// `plugin.toml` is missing or cannot be parsed.
    Manifest,
    /// `api` differs from this version's.
    Api,
    /// `main.js` is missing.
    Main,
    /// `main.js` is too large.
    TooBig,
}

fn plugins_dir() -> Option<PathBuf> {
    crate::config::argo_config_dir().map(|d| d.join("plugins"))
}

fn problem_of(dir: &Path) -> (String, Option<PluginProblem>) {
    let manifest = fs::read_to_string(dir.join("plugin.toml"))
        .ok()
        .and_then(|text| toml::from_str::<Manifest>(&text).ok());
    let Some(manifest) = manifest else {
        return (String::new(), Some(PluginProblem::Manifest));
    };
    let description = manifest.description.chars().take(200).collect();
    if manifest.api != API_VERSION {
        return (description, Some(PluginProblem::Api));
    }
    let problem = match fs::metadata(dir.join("main.js")) {
        Ok(meta) if !meta.is_file() => Some(PluginProblem::Main),
        Ok(meta) if meta.len() > MAX_MAIN_BYTES => Some(PluginProblem::TooBig),
        Ok(_) => None,
        Err(_) => Some(PluginProblem::Main),
    };
    (description, problem)
}

/// Plugins in `dir`, in name order (empty if `dir` is missing). Non-directories and directories whose
/// name breaks the file name rule (`profiles::valid_name`) are not counted.
pub(crate) fn list_in(dir: &Path) -> Vec<PluginInfo> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<PluginInfo> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_string();
            // `DirEntry::metadata` does not follow symlinks; `fs::metadata` does. Plugins are often
            // written in a repository and symlinked here.
            if !crate::profiles::valid_name(&name) || !fs::metadata(e.path()).ok()?.is_dir() {
                return None;
            }
            let (description, problem) = problem_of(&e.path());
            Some(PluginInfo { name, description, problem, error: None })
        })
        .collect();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found.truncate(MAX_PLUGINS);
    found
}

/// The contents of `main.js`. A plugin with a problem is not handed over.
pub(crate) fn read_in(dir: &Path, name: &str) -> Result<String, PluginProblem> {
    if !crate::profiles::valid_name(name) {
        return Err(PluginProblem::Manifest);
    }
    let plugin = dir.join(name);
    if let (_, Some(problem)) = problem_of(&plugin) {
        return Err(problem);
    }
    fs::read_to_string(plugin.join("main.js")).map_err(|_| PluginProblem::Main)
}

/// The result of running them (reported by the terminal window).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginReport {
    /// Failed plugin → reason.
    #[serde(default)]
    pub errors: BTreeMap<String, String>,
    /// Screen-effect presets added by plugins (listed among the settings choices).
    #[serde(default)]
    pub effect_presets: Vec<EffectPresetName>,
    /// Live-background presets added by plugins (same shape, listed under "Live background" in settings).
    #[serde(default)]
    pub backdrop_presets: Vec<EffectPresetName>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EffectPresetName {
    pub name: String,
    pub label: String,
    /// Language → display name (when the plugin gave one per language). Passed to the settings window as is.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct PluginRuntime(Mutex<PluginReport>);

impl PluginRuntime {
    fn get(&self) -> PluginReport {
        self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone()
    }
}

/// What the settings list shows, plus the results of running.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginList {
    pub plugins: Vec<PluginInfo>,
    pub effect_presets: Vec<EffectPresetName>,
    pub backdrop_presets: Vec<EffectPresetName>,
    /// The plugins folder (shown on screen; where the person puts files).
    pub dir: String,
}

#[tauri::command]
pub fn list_plugins(runtime: tauri::State<PluginRuntime>) -> PluginList {
    let dir = plugins_dir();
    let report = runtime.get();
    let mut plugins = dir.as_deref().map(list_in).unwrap_or_default();
    for p in &mut plugins {
        p.error = report.errors.get(&p.name).cloned();
    }
    PluginList {
        plugins,
        effect_presets: report.effect_presets,
        backdrop_presets: report.backdrop_presets,
        dir: dir.map(|d| d.display().to_string()).unwrap_or_default(),
    }
}

#[tauri::command]
pub fn read_plugin(name: String) -> Result<String, PluginProblem> {
    read_in(&plugins_dir().ok_or(PluginProblem::Manifest)?, &name)
}

/// The terminal window reports the result after loading. Other windows (settings) are told to reload the list.
#[tauri::command]
pub fn report_plugins(
    window: tauri::Window,
    app: tauri::AppHandle,
    report: PluginReport,
    runtime: tauri::State<PluginRuntime>,
) {
    *runtime.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = report;
    crate::config::emit_to_others(&app, window.label(), "plugins-reported", ());
}

/// "Reload" in settings: asks the other windows (the terminal) to unload and load everything again.
/// The folder is not watched; whoever edited `main.js` presses it.
#[tauri::command]
pub fn reload_plugins(window: tauri::Window, app: tauri::AppHandle) {
    crate::config::emit_to_others(&app, window.label(), "plugins-reload", ());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("argotty-plugins-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(root: &Path, name: &str, manifest: Option<&str>, main: Option<&str>) {
        let p = root.join(name);
        fs::create_dir_all(&p).unwrap();
        if let Some(text) = manifest {
            fs::write(p.join("plugin.toml"), text).unwrap();
        }
        if let Some(text) = main {
            fs::write(p.join("main.js"), text).unwrap();
        }
    }

    const OK: &str = "description = \"Green phosphor\"\napi = 1\n";

    #[test]
    fn a_plugin_with_a_manifest_and_a_main_is_listed_and_read() {
        let d = dir("ok");
        put(&d, "green-crt", Some(OK), Some("export default () => {}"));
        assert_eq!(
            list_in(&d),
            [PluginInfo { name: "green-crt".into(), description: "Green phosphor".into(), problem: None, error: None }]
        );
        assert_eq!(read_in(&d, "green-crt").as_deref(), Ok("export default () => {}"));
    }

    #[test]
    fn each_way_of_being_unreadable_is_told_apart_and_none_is_handed_over() {
        let d = dir("problems");
        put(&d, "no-manifest", None, Some("x"));
        put(&d, "broken", Some("api = = 1"), Some("x"));
        put(&d, "no-api", Some("description = \"x\"\n"), Some("x"));
        put(&d, "newer", Some("api = 2\n"), Some("x"));
        put(&d, "no-main", Some(OK), None);
        put(&d, "big", Some(OK), Some(&"x".repeat(MAX_MAIN_BYTES as usize + 1)));
        fs::create_dir_all(d.join("dir-main").join("main.js")).unwrap();
        fs::write(d.join("dir-main").join("plugin.toml"), OK).unwrap();

        let problems: Vec<(String, Option<PluginProblem>)> =
            list_in(&d).into_iter().map(|p| (p.name, p.problem)).collect();
        assert_eq!(
            problems,
            [
                ("big".to_string(), Some(PluginProblem::TooBig)),
                ("broken".to_string(), Some(PluginProblem::Manifest)),
                ("dir-main".to_string(), Some(PluginProblem::Main)),
                ("newer".to_string(), Some(PluginProblem::Api)),
                ("no-api".to_string(), Some(PluginProblem::Manifest)),
                ("no-main".to_string(), Some(PluginProblem::Main)),
                ("no-manifest".to_string(), Some(PluginProblem::Manifest)),
            ]
        );
        for (name, problem) in problems {
            assert_eq!(read_in(&d, &name), Err(problem.unwrap()), "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_plugin_folder_may_be_a_symlink() {
        let d = dir("symlink");
        let elsewhere = dir("symlink-target");
        put(&elsewhere, "real", Some(OK), Some("export default () => {}"));
        std::os::unix::fs::symlink(elsewhere.join("real"), d.join("linked")).unwrap();
        std::os::unix::fs::symlink(elsewhere.join("gone"), d.join("dangling")).unwrap();
        assert_eq!(list_in(&d).into_iter().map(|p| (p.name, p.problem)).collect::<Vec<_>>(), [("linked".to_string(), None)]);
        assert_eq!(read_in(&d, "linked").as_deref(), Ok("export default () => {}"));
    }

    #[test]
    fn only_directories_with_a_plain_name_count() {
        let d = dir("names");
        put(&d, "fine", Some(OK), Some("x"));
        put(&d, ".hidden", Some(OK), Some("x"));
        fs::write(d.join("a-file"), "x").unwrap();
        assert_eq!(list_in(&d).into_iter().map(|p| p.name).collect::<Vec<_>>(), ["fine"]);
        assert_eq!(list_in(&d.join("absent")), []);
        // nothing outside the folder is read
        assert_eq!(read_in(&d, "../fine"), Err(PluginProblem::Manifest));
        assert_eq!(read_in(&d, "absent"), Err(PluginProblem::Manifest));
    }
}
