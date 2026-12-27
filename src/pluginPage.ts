// pluginPage.ts: the Settings → Plugins page (`src-tauri/src/plugins.rs`).
//
// The master switch (off by default, confirmed factually once when turning on) and the list of found
// plugins (per-plugin on/off, why one cannot be read, why one failed to run).
// Switching takes effect at once: when the settings reach the terminal window it unloads and reloads
// everything (`pluginLoader.ts`). After editing `main.js` press "Reload"; the folder is not watched.
//
// Plugins come with the paid plan (`pluginPass.ts`). Without it the switches are off and cannot be pressed,
// and a line says so with a way to the Account page; the settings themselves are left as they were.
//
// It also lists the screen effects plugins added under "Screen effects" (plugins do not run in the
// settings window, so it reads the names the terminal window reported to Rust).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { commitConfig } from "./configBus";
import { currentSettings } from "./themes";
import { i18n } from "./i18n";
import { setPluginEffects } from "./effectPage";
import { alwaysOpen, onPlanTold, pluginsAllowed } from "./pluginPass";

type Problem = "manifest" | "api" | "main" | "too_big";

interface PluginList {
  plugins: Array<{ name: string; description: string; problem: Problem | null; error: string | null }>;
  effectPresets: Array<{ name: string; label: string; labels?: Record<string, string> }>;
  backdropPresets: Array<{ name: string; label: string; labels?: Record<string, string> }>;
  dir: string;
}

/** What the server said in this window; before that, the pass the terminal window keeps. */
let planOpen: boolean | null = null;
const open = (): boolean => alwaysOpen() || (planOpen ?? pluginsAllowed());

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

function problemText(p: Problem): string {
  switch (p) {
    case "api":
      return i18n.t("settings.plugins.problem_api");
    case "main":
      return i18n.t("settings.plugins.problem_main");
    case "too_big":
      return i18n.t("settings.plugins.problem_too_big");
    default:
      return i18n.t("settings.plugins.problem_manifest");
  }
}

/** Saves the enabled names, updated to match the list's current state. */
function setEnabled(name: string, on: boolean): void {
  const rest = currentSettings.plugins.filter((n) => n !== name);
  currentSettings.plugins = on ? [...rest, name].sort() : rest;
  commitConfig();
}

function row(p: PluginList["plugins"][number]): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "setting-row plugin-row";

  const text = document.createElement("div");
  text.className = "plugin-text";
  const name = document.createElement("span");
  name.className = "plugin-name";
  name.textContent = p.name;
  text.append(name);
  // The description is the plugin's own text (not translated); the reason is ours.
  const sub = p.problem ? problemText(p.problem) : p.error ? `${i18n.t("settings.plugins.failed")} ${p.error}` : p.description;
  if (sub) {
    const line = document.createElement("span");
    line.className = "setting-sublabel";
    line.classList.toggle("plugin-trouble", Boolean(p.problem || p.error));
    line.textContent = sub;
    text.append(line);
  }

  const toggle = document.createElement("label");
  toggle.className = "toggle-switch";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = open() && !p.problem && currentSettings.plugins.includes(p.name);
  box.disabled = !open() || Boolean(p.problem) || !currentSettings.pluginsEnabled;
  box.setAttribute("aria-label", p.name);
  box.addEventListener("change", () => setEnabled(p.name, box.checked));
  const slider = document.createElement("span");
  slider.className = "toggle-slider";
  toggle.append(box, slider);

  wrap.append(text, toggle);
  return wrap;
}

function syncLock(): void {
  const master = el<HTMLInputElement>("setting-plugins-enabled");
  if (master) {
    master.checked = open() && currentSettings.pluginsEnabled;
    master.disabled = !open();
  }
  el("plugin-locked")?.classList.toggle("hidden", open());
}

async function refresh(): Promise<void> {
  const list = el("plugin-list");
  if (!list) return;
  let found: PluginList = { plugins: [], effectPresets: [], backdropPresets: [], dir: "" };
  try {
    found = await invoke<PluginList>("list_plugins");
  } catch (e) {
    console.warn("[plugins] list failed:", e);
  }
  list.replaceChildren(...found.plugins.map(row));
  el("plugin-empty")?.classList.toggle("hidden", found.plugins.length > 0);
  const dir = el("plugin-dir");
  if (dir) dir.textContent = found.dir;
  // List them among the screen effects (`effectPage.ts`). Pass the folder plugins' on/off too, so a missing
  // chosen effect can be reported as switched off or not installed.
  setPluginEffects(
    found.effectPresets,
    found.plugins.map((p) => ({ name: p.name, on: open() && currentSettings.plugins.includes(p.name), broken: Boolean(p.problem || p.error) })),
    found.dir,
    found.backdropPresets ?? [],
  );
}

/** Once, when building the settings screen. */
export function initPluginPage(): void {
  const master = el<HTMLInputElement>("setting-plugins-enabled");
  if (!master || !el("plugin-list")) return;
  const warning = el<HTMLDialogElement>("plugin-warning");
  onPlanTold((paid) => {
    planOpen = paid;
    syncLock();
    void refresh();
  });
  syncLock();
  el("btn-plugins-plan")?.addEventListener("click", () => el("settings-nav-account")?.click());

  const set = (on: boolean): void => {
    currentSettings.pluginsEnabled = on;
    master.checked = on;
    commitConfig();
    void refresh();
  };
  master.addEventListener("change", () => {
    if (!master.checked) return set(false);
    // Before turning on, show the facts once and confirm; stays off until then. Shown as a `<dialog>`
    // on top (inserting into the row would shift what is below). Esc and an outside click cancel.
    master.checked = false;
    if (warning) warning.showModal();
    else set(true); // no confirmation surface: do not block (it is always there)
  });
  el("btn-plugins-confirm")?.addEventListener("click", () => {
    warning?.close();
    set(true);
  });
  el("btn-plugins-cancel")?.addEventListener("click", () => warning?.close());
  // Clicking outside (the dimmed area) cancels; clicks inside do not target the `<dialog>` itself.
  warning?.addEventListener("click", (e) => {
    if (e.target === warning) warning.close();
  });

  // "Reload": ask the terminal window (`reload_plugins` in `plugins.rs`). `plugins-reported` arrives when done.
  el("btn-plugins-reload")?.addEventListener("click", () => {
    invoke("reload_plugins").catch(console.error);
  });
  // The terminal window finished loading (startup, reload, on/off): show failures and added presets again.
  void listen("plugins-reported", () => {
    syncLock();
    void refresh();
  });

  void refresh();
}
