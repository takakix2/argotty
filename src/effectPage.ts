// effectPage.ts: the settings → "Screen effects" page (`effectRules.ts`).
//
// The switch (wired by `settings.ts`) and the list of effects (radio buttons drawn as a ✓ on the left).
// The list has the built-ins (only simple ones) and those added by plugins (elaborate ones such as CRT). The
// live background list has the same shape (sakura built in; snow and rain are plugins). Plugins do not run in the
// settings window, so `pluginPage.ts` reads the added names from Rust and passes them in with `setPluginEffects`.
// Nothing can be chosen while the switch is off (the chosen effect is remembered).

import { commitConfig } from "./configBus";
import {
  activeEffect,
  applyEffect,
  EFFECT_BUILTIN,
  EFFECT_FIRST,
  fileEffectPresets,
  labelIn,
  missingChoice,
  missingReason,
  type MissingReason,
  type PluginState,
} from "./effectRules";
import { applyBackdrop } from "./backdrop";
import { BACKDROP_FIRST, BACKDROPS, chosenBackdrop, fileBackdropPresets, sceneOf } from "./backdropRules";
import { i18n } from "./i18n";
import { currentSettings } from "./themes";

/** Display names of built-in effects (dictionary keys). Spell the keys out: built-up keys count as unused in
 *  the dictionary test. */
const BUILTIN_LABEL: Record<string, string> = {
  scanlines: "settings.effect.scanlines",
  "phosphor-green": "settings.effect.phosphor-green",
  "phosphor-amber": "settings.effect.phosphor-amber",
};

/** Name and display name of something a plugin added (per-language names in `labels`, see `PresetLabel` in
 *  `effectRules.ts`). */
type PresetName = { name: string; label: string; labels?: Record<string, string> };
let pluginEffects: PresetName[] = [];
/** Live backgrounds added by plugins (also passed by `pluginPage.ts`). */
let pluginBackdrops: PresetName[] = [];
/** The plugins in the folder, to decide why an effect is missing (passed by `pluginPage.ts`). */
let pluginStates: PluginState[] = [];
/** Path of the plugin folder (`dir` of `list_plugins`). Shown in the "not installed" message. */
let pluginDir = "";
/** Whether plugin effects have been read at least once, so nothing is called missing before that
 *  (`pluginPage.ts` reads on open). */
let pluginEffectsKnown = false;

/** One row of a list: a real radio button (hidden from view, keeping arrow keys and screen readers), a ✓, the name.
 *  Looks like the profile list; the OS radio circle differs between WebKitGTK, WebView2 and WebKit. */
export function radioRow(opts: {
  group: string;
  value: string;
  checked: boolean;
  disabled: boolean;
  label: string;
  i18nKey?: string;
  onPick: () => void;
}): HTMLElement {
  const row = document.createElement("label");
  row.className = "effect-item";
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = opts.group;
  radio.value = opts.value;
  radio.checked = opts.checked;
  radio.disabled = opts.disabled;
  radio.addEventListener("change", () => {
    if (radio.checked) opts.onPick();
  });
  const mark = document.createElement("span");
  mark.className = "effect-item-mark";
  mark.setAttribute("aria-hidden", "true"); // CSS draws the ✓ from `:checked`
  const text = document.createElement("span");
  if (opts.i18nKey) text.dataset.i18n = opts.i18nKey; // re-translated when the language changes
  text.textContent = opts.label;
  row.append(radio, mark, text);
  return row;
}

function item(name: string, label: string, i18nKey?: string): HTMLElement {
  return radioRow({
    group: "setting-effect",
    value: name,
    // With nothing chosen yet (""), mark the first effect, which is used when the switch is turned on.
    checked: (currentSettings.effect || EFFECT_FIRST) === name,
    disabled: !currentSettings.effectEnabled,
    label,
    i18nKey,
    onPick: () => {
      currentSettings.effect = name;
      commitConfig();
      applyEffect(activeEffect(currentSettings));
    },
  });
}

/** Message per reason for being missing (dictionary keys, spelled out as above). The effect name is in the row's
 *  heading, so the message does not repeat it and says only the reason. */
const MISSING_LABEL: Record<MissingReason, string> = {
  off: "settings.effect.missing_off",
  broken: "settings.effect.missing_broken",
  absent: "settings.effect.missing_absent",
  unknown: "settings.effect.missing_unknown",
};

/** The row for something chosen that is not on this machine (0 or 1 rows): a ✓ row that does nothing when pressed,
 *  plus the reason. Shared by effects and live backgrounds. `name` is what `missingChoice` returned (or `null`). */
function missingRows(group: string, name: string | null): HTMLElement[] {
  if (!pluginEffectsKnown || name === null) return [];
  const reason = missingReason(name, currentSettings.pluginsEnabled, pluginStates);
  const row = radioRow({
    group,
    value: name,
    checked: true,
    disabled: true,
    label: name,
    onPick: () => {},
  });
  row.classList.add("missing");
  const why = document.createElement("span");
  why.className = "effect-item-missing";
  // The path differs per computer (`C:\Users\…` on Windows), so show what Rust returned, as the Plugins page does.
  const args = { dir: pluginDir };
  why.dataset.i18n = MISSING_LABEL[reason];
  why.dataset.i18nArgs = JSON.stringify(args);
  why.textContent = i18n.t(MISSING_LABEL[reason], args);
  row.append(why);
  return [row];
}

/** File entries followed by plugin entries with other names (with the same name the file wins, so one row). */
function withFiles(files: PresetName[], plugins: PresetName[]): PresetName[] {
  return [...files, ...plugins.filter((p) => !files.some((f) => f.name === p.name))];
}

/** Brings the switch and the list in line with the settings (on load, on a change by another window, on
 *  toggling). */
export function syncEffectPage(): void {
  const enabled = document.getElementById("setting-effect-enabled") as HTMLInputElement | null;
  if (enabled) enabled.checked = currentSettings.effectEnabled;
  const list = document.getElementById("effect-list");
  if (!list) return;
  list.classList.toggle("disabled", !currentSettings.effectEnabled);
  const addedEffects = withFiles(fileEffectPresets(), pluginEffects);
  list.replaceChildren(
    ...Object.keys(EFFECT_BUILTIN).map((name) => {
      const key = BUILTIN_LABEL[name];
      return key ? item(name, i18n.t(key), key) : item(name, name);
    }),
    ...addedEffects.map((p) => item(p.name, labelIn(p, i18n.getActiveLanguage()))),
    // The effect named in the settings is neither built in nor added by a plugin (say, a profile naming another
    // machine's plugin effect), so nothing is overlaid. Show the name with a ✓ and the reason.
    ...missingRows(
      "setting-effect",
      missingChoice(currentSettings.effectEnabled, currentSettings.effect, Object.keys(EFFECT_BUILTIN), addedEffects.map((p) => p.name)),
    ),
  );
  syncBackdropList();
}

/** Display names of live backgrounds (dictionary keys, spelled out as above). */
const BACKDROP_LABEL: Record<string, string> = {
  sakura: "settings.backdrop.sakura",
};

/** The line under "Background image": while the chosen live background has a photo or dimming, says why the
 *  settings there have no effect. */
function syncSceneNote(): void {
  const note = document.getElementById("bg-scene-note");
  if (!note) return;
  const name = chosenBackdrop(currentSettings);
  note.classList.toggle("hidden", !sceneOf(name));
  const preset = fileBackdropPresets().find((p) => p.name === name);
  note.textContent = preset ? i18n.t("settings.terminal.background_scene", { name: labelIn(preset, i18n.getActiveLanguage()) }) : "";
}

/** The live background switch and list (radio buttons). Separate from the screen effect switch but of the
 *  same shape (nothing selectable while off, choice remembered). There is no "None": the switch does that. */
function syncBackdropList(): void {
  syncSceneNote();
  const enabled = document.getElementById("setting-backdrop-enabled") as HTMLInputElement | null;
  if (enabled) enabled.checked = currentSettings.backdropEnabled;
  const list = document.getElementById("backdrop-list");
  if (!list) return;
  list.classList.toggle("disabled", !currentSettings.backdropEnabled);
  const row = (name: string, label: string, i18nKey?: string): HTMLElement =>
    radioRow({
      group: "setting-backdrop",
      value: name,
      // With nothing chosen yet (""), mark the first one, used when the switch is turned on.
      checked: (currentSettings.backdrop || BACKDROP_FIRST) === name,
      disabled: !currentSettings.backdropEnabled,
      label,
      i18nKey,
      onPick: () => {
        currentSettings.backdrop = name;
        commitConfig();
        applyBackdrop(chosenBackdrop(currentSettings));
        syncSceneNote();
      },
    });
  const addedBackdrops = withFiles(fileBackdropPresets(), pluginBackdrops);
  list.replaceChildren(
    ...BACKDROPS.map((name) => {
      const key = BACKDROP_LABEL[name];
      return key ? row(name, i18n.t(key), key) : row(name, name);
    }),
    ...addedBackdrops.map((p) => row(p.name, labelIn(p, i18n.getActiveLanguage()))),
    // The chosen one is missing (the snow or rain plugin not running on this computer): give the reason, as
    // for effects.
    ...missingRows(
      "setting-backdrop",
      missingChoice(currentSettings.backdropEnabled, currentSettings.backdrop, BACKDROPS, addedBackdrops.map((p) => p.name)),
    ),
  );
}

/** Screen effects and live backgrounds added by plugins (`pluginPage.ts` passes the names delivered by the
 *  terminal window). */
export function setPluginEffects(list: PresetName[], plugins: PluginState[] = [], dir = "", backdrops: PresetName[] = []): void {
  pluginEffects = list;
  pluginBackdrops = backdrops;
  pluginStates = plugins;
  pluginDir = dir;
  pluginEffectsKnown = true;
  syncEffectPage();
}
