// pluginLoader.ts: loads and runs the enabled plugins (terminal window only).
//
// A plugin runs directly in this window, so it can do anything Argotty and the shell can. Only those
// named in `plugins` are loaded, and only with `pluginsEnabled` set (both set by a person in the
// settings window), and only on the paid plan (`pluginPass.ts`).
//
// There is one way to load: unload everything, then load again. Startup, "Reload" in settings and
// switching on/off all go through `loadPlugins()`; `unloadPlugins()` is the only unload path. The
// folder is not watched (it is read only when asked).
//
// One plugin failing leaves the rest and the app working. Failures and the added screen-effect
// presets are reported to Rust (the settings window lists them; `report_plugins` in `plugins.rs`).

import { invoke } from "@tauri-apps/api/core";
import { startPlugin, type PluginMain, type RunningPlugin } from "./pluginApi";
import { activeEffect, addedEffectPresets, applyEffect } from "./effectRules";
import { addedBackdropPresets, chosenBackdrop } from "./backdropRules";
import { askPlan, keepPass, pluginsAllowed } from "./pluginPass";
import { currentSettings } from "./themes";

interface PluginList {
  plugins: Array<{ name: string; problem: string | null }>;
}

const running: RunningPlugin[] = [];
/** The settings (whether to load, and which) used last time; compared on every settings change to decide a
 *  reload. */
let loadedFor: string | null = null;
/** One reload at a time (overlapping ones would load on top of things still being unloaded). */
let queue: Promise<void> = Promise.resolve();

/** Shortens a failure reason to a length the list can show. */
export function errorLine(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return text.replace(/\s+/g, " ").slice(0, 300);
}

/** The part of the settings that determines how plugins are loaded. */
export function pluginSettingsKey(s: { pluginsEnabled: boolean; plugins: string[] }): string {
  return JSON.stringify([s.pluginsEnabled, s.pluginsEnabled ? [...s.plugins].sort() : []]);
}

/** Reads `main.js` as an ES module and returns its `export default` function. */
async function mainOf(name: string): Promise<PluginMain> {
  const code = await invoke<string>("read_plugin", { name });
  const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const mod = (await import(/* @vite-ignore */ url)) as { default?: unknown };
    if (typeof mod.default !== "function") throw new Error("main.js has no default export function");
    return mod.default as PluginMain;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Unloads every loaded plugin. */
export function unloadPlugins(): void {
  for (const p of running.splice(0).reverse()) p.stop();
}

const wantsPlugins = (): boolean => currentSettings.pluginsEnabled && currentSettings.plugins.length > 0;

async function reload(): Promise<void> {
  // Layer handling (`backdrop.ts`) is imported only when reloading: importing it at the top would drag
  // Tauri window machinery into the tests of this module's small rules and break them.
  const { applyBackdrop } = await import("./backdrop");
  unloadPlugins();
  loadedFor = pluginSettingsKey(currentSettings);
  const errors: Record<string, string> = {};
  if (wantsPlugins() && pluginsAllowed()) {
    let known: PluginList["plugins"] = [];
    try {
      known = (await invoke<PluginList>("list_plugins")).plugins;
    } catch (e) {
      console.warn("[plugin] list failed", e);
    }
    for (const name of [...currentSettings.plugins]) {
      const info = known.find((p) => p.name === name);
      if (!info || info.problem) continue; // gone or unreadable ones are not run (the list shows why)
      try {
        running.push(
          startPlugin(name, await mainOf(name), () => activeEffect(currentSettings), {
            current: () => chosenBackdrop(currentSettings),
            apply: applyBackdrop,
          }),
        );
      } catch (e) {
        errors[name] = errorLine(e);
        console.warn(`[plugin] ${name} could not be started`, e);
      }
    }
  }
  applyEffect(activeEffect(currentSettings)); // applies here if the settings point at a plugin preset (and comes off if unloaded)
  applyBackdrop(chosenBackdrop(currentSettings)); // same for the live background
  await invoke("report_plugins", {
    report: { errors, effectPresets: addedEffectPresets(), backdropPresets: addedBackdropPresets() },
  }).catch(console.error);
}

/** Unloads and reloads everything (startup, "Reload" in settings). Starts after the previous reload finishes. */
export function loadPlugins(): Promise<void> {
  queue = queue.then(reload, reload);
  return queue;
}

/** The plan is known: plugins come and go with it. */
export function planKnown(paid: boolean): void {
  if (keepPass(paid)) void loadPlugins();
}

/** At startup: runs what the kept pass allows, then asks the server. Whoever uses no plugins asks nothing. */
export async function startPlugins(): Promise<void> {
  await loadPlugins();
  if (!wantsPlugins()) return;
  const paid = await askPlan();
  if (paid !== null) planKnown(paid);
}

/** Settings arrived: reload if "whether/which" changed, so switching on/off takes effect at once. */
export function reloadPluginsIfSettingsChanged(): void {
  if (loadedFor !== null && pluginSettingsKey(currentSettings) !== loadedFor) void loadPlugins();
}
