// effectRules.ts — screen effects: playful scanlines and colors overlaid on the terminal. Off by default.
// Imports nothing.
//
// The overlay is drawn by CSS (the "screen effects" part of `styles.css`, `.pane-body::before` / `::after`) from
// the values (`--crt-*`). A preset is a set of those values (data): two are built in and plugins can add more
// (`argotty.effect` in `pluginApi.ts`). This file only validates values and applies them to the screen.

/** The values that decide the overlay. */
export interface EffectValues {
  /** Strength of the horizontal scanlines (0–1). */
  scanline: number;
  /** Height of one scanline pair (CSS px). */
  scanlineSize: number;
  /** Strength of the vertical RGB mask (0–1). */
  mask: number;
  /** Width of one mask triad (CSS px). */
  maskSize: number;
  /** Darkness of the corners (0–1). */
  vignette: number;
  /** Strength of the color (0–1). Pulls the screen's hue toward `tintColor` (keeping brightness, like a
   *  monochrome phosphor). */
  tint: number;
  /** The color to pull toward (`#rrggbb`). */
  tintColor: string;
}

/** Numeric fields (everything but `tintColor`). */
type NumberKey = Exclude<keyof EffectValues, "tintColor">;

/** Range per value. Numbers outside are clamped. */
const RANGE: Record<NumberKey, [number, number]> = {
  scanline: [0, 1],
  scanlineSize: [1, 12],
  mask: [0, 1],
  maskSize: [1, 24],
  vignette: [0, 1],
  tint: [0, 1],
};

/** Color format. Anything else is dropped (no arbitrary strings reach CSS). */
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Fields drawn via CSS variables. Color (`tint` / `tintColor`) is drawn by a filter instead (`tintMatrix`). */
const CSS_VAR: Record<Exclude<NumberKey, "tint">, [name: string, unit: string]> = {
  scanline: ["--crt-scanline-opacity", ""],
  scanlineSize: ["--crt-scanline-size", "px"],
  mask: ["--crt-mask-opacity", ""],
  maskSize: ["--crt-mask-size", "px"],
  vignette: ["--crt-vignette", ""],
};

/** Values that overlay nothing (the base for fields a preset does not set). */
export const EFFECT_NONE: EffectValues = {
  scanline: 0, scanlineSize: 2, mask: 0, maskSize: 3, vignette: 0, tint: 0, tintColor: "#33ff66",
};

/** Built-in presets. Names are the values of the settings choices (display name: dictionary
 *  `settings.effect.<name>`). */
export const EFFECT_BUILTIN: Record<string, EffectValues> = {
  // Scanlines only.
  scanlines: { ...EFFECT_NONE, scanline: 0.25 },
  // Only simple presets are built in. `crt` is a sample file (`docs/effects/crt.toml`); placing it gives the
  // preset of that name.
  // Monochrome phosphors (no scanlines: color alone sets them apart).
  // The vignette is milder than a CRT's 0.18 so that the color dominates.
  "phosphor-green": { ...EFFECT_NONE, tint: 1, tintColor: "#33ff66", vignette: 0.12 },
  "phosphor-amber": { ...EFFECT_NONE, tint: 1, tintColor: "#ffb000", vignette: 0.12 },
};

/** The look when the switch is first turned on (nothing chosen yet). */
export const EFFECT_FIRST = "scanlines";

/** Name of the look to overlay now; `""` (nothing) if the switch is off. */
export function activeEffect(settings: { effectEnabled: boolean; effect: string }): string {
  return settings.effectEnabled ? settings.effect || EFFECT_FIRST : "";
}

/**
 * The name of the selected item that does not exist on this machine (null if none). Shared by screen effects and
 * live backgrounds (plugins can add to both). Plugins are not synced between machines, so a profile may point to
 * another machine's plugin preset and show nothing; settings uses this to say so instead of staying silent.
 * `available` lists what plugins add right now. No problem if the switch is off or nothing is selected (`""`).
 */
export function missingChoice(enabled: boolean, name: string, builtin: readonly string[], available: readonly string[]): string | null {
  if (!enabled || name === "") return null;
  if (builtin.includes(name) || available.includes(name)) return null;
  return name;
}

/** Whether the selected screen effect is missing here (the screen effect version of `missingChoice`). */
export function missingEffect(settings: { effectEnabled: boolean; effect: string }, available: readonly string[]): string | null {
  return missingChoice(settings.effectEnabled, settings.effect, Object.keys(EFFECT_BUILTIN), available);
}

/** Why something is missing. Only what the plugin folder and switch states can tell. */
export type MissingReason =
  /** Disabled (the global switch is off, or the plugin with the same name is off). */
  | "off"
  /** The plugin with the same name failed to start (unreadable or crashed). */
  | "broken"
  /** Everything in the folder is running and none added it: not installed on this computer. */
  | "absent"
  /** Other disabled plugins exist and it may belong to one of them (a disabled plugin does not run, so we
   *  cannot ask what it adds). */
  | "unknown";

/** One plugin in the folder (what `list_plugins` saw, plus its switch). */
export interface PluginState {
  name: string;
  /** Whether it is on in settings (separate from the global switch). */
  on: boolean;
  /** Unreadable, or crashed when run. */
  broken: boolean;
}

/**
 * Reason for something missing (the name `missingChoice` returned). The preset name and the plugin name are
 * different things (one plugin can add any number), so "a plugin with the same name" is only a clue: if not found,
 * say "unknown" rather than guess. Only plugins can add non-built-ins, so with the global switch off "off" is
 * certain.
 */
export function missingReason(name: string, pluginsEnabled: boolean, plugins: readonly PluginState[]): MissingReason {
  if (!pluginsEnabled) return "off";
  const same = plugins.find((p) => p.name === name);
  // Check broken first: an unreadable plugin's switch cannot be pressed, so "off" would suggest enabling it
  // fixes it.
  if (same?.broken) return "broken";
  if (same && !same.on) return "off";
  // A same-named plugin is running without adding it, or there is none: it depends on whether another plugin
  // is idle.
  const idle = plugins.some((p) => !p.on || p.broken);
  return idle ? "unknown" : "absent";
}

/** Name and reason when the selected screen effect is missing. */
export function missingEffectReason(
  settings: { effectEnabled: boolean; effect: string; pluginsEnabled: boolean },
  available: readonly string[],
  plugins: readonly PluginState[],
): { name: string; reason: MissingReason } | null {
  const name = missingEffect(settings, available);
  return name === null ? null : { name, reason: missingReason(name, settings.pluginsEnabled, plugins) };
}

/**
 * Display name of a preset. Plugins may pass one string or one per language (`{ en: "Rain", ja: "..." }`), since a
 * single string does not change when the language is switched.
 * `label` is what to use when the language lookup fails (the string, or for per-language labels `en`, else
 * the name). Shared by screen effects and live backgrounds.
 */
export interface PresetLabel {
  label: string;
  /** Language → display name. Empty when given as one string. */
  labels: Record<string, string>;
}

/** Shape of a language key (`en` / `ja` / `pt-BR` ...). */
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

/** Take the display name a plugin passed, dropping malformed entries and empty strings. */
export function presetLabel(raw: unknown, name: string): PresetLabel {
  if (typeof raw === "string") return { label: raw || name, labels: {} };
  const labels: Record<string, string> = {};
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    for (const [lang, text] of Object.entries(raw)) if (LANG.test(lang) && typeof text === "string" && text) labels[lang] = text;
  }
  return { label: labels.en ?? name, labels };
}

/** Display name in that language (`label` if none). */
export function labelIn(p: { label: string; labels?: Record<string, string> }, language: string): string {
  return p.labels?.[language] ?? p.label;
}

/** Form passed to the settings list (`labels` omitted when there are no per-language names). */
export function presetListing(name: string, l: PresetLabel): { name: string; label: string; labels?: Record<string, string> } {
  return Object.keys(l.labels).length > 0 ? { name, label: l.label, labels: l.labels } : { name, label: l.label };
}

/** Presets added by plugins (only while the plugin runs). `owner` is the adding plugin's name. */
const added = new Map<string, { label: PresetLabel; values: EffectValues; owner: string }>();

/** Allowed preset names (also written to the config file). */
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Take the numbers (clamped) and color (`#rrggbb` only) from `values` over `base`. Malformed or unknown
 *  fields are ignored. */
export function mergeEffect(base: EffectValues, values: unknown): EffectValues {
  const out = { ...base };
  if (typeof values !== "object" || values === null) return out;
  const color = (values as Record<string, unknown>).tintColor;
  if (typeof color === "string" && COLOR.test(color)) out.tintColor = color.toLowerCase();
  for (const key of Object.keys(RANGE) as NumberKey[]) {
    const v = (values as Record<string, unknown>)[key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const [lo, hi] = RANGE[key];
    out[key] = Math.min(hi, Math.max(lo, v));
  }
  return out;
}

/**
 * Add a preset. Returns `false` if the name is malformed, is built in, or was added by another plugin.
 * The same plugin adding the same name again replaces it.
 */
export function addEffectPreset(name: string, values: unknown, label?: unknown, owner = ""): boolean {
  if (typeof name !== "string" || !NAME.test(name) || name in EFFECT_BUILTIN) return false;
  const held = added.get(name);
  if (held && held.owner !== owner) return false;
  added.set(name, { label: presetLabel(label, name), values: mergeEffect(EFFECT_NONE, values), owner });
  return true;
}

/** Remove the presets a plugin added (when unloading it, `pluginApi.ts`). */
export function removeEffectPresetsOf(owner: string): void {
  for (const [name, p] of added) if (p.owner === owner) added.delete(name);
}

/** Remove all added presets (for tests). */
export function clearAddedEffectPresets(): void {
  added.clear();
}

/** Names and display names of added presets (listed in the settings choices). */
export function addedEffectPresets(): Array<{ name: string; label: string; labels?: Record<string, string> }> {
  return [...added].map(([name, p]) => presetListing(name, p.label));
}

/** Values of the named preset. `null` for unknown names and off (`""`). */
export function effectValuesOf(name: unknown): EffectValues | null {
  if (typeof name !== "string" || name === "") return null;
  return EFFECT_BUILTIN[name] ?? fromFiles.get(name)?.values ?? added.get(name)?.values ?? null;
}

/** Presets from files (`$ARGOTTY_SPACE/argotty/effects/`, `presetFiles.ts`). Looked up before plugin presets
 *  of the same name. */
const fromFiles = new Map<string, { label: PresetLabel; values: EffectValues }>();

/** Replace the file presets wholesale. Malformed names and built-in names are skipped. */
export function setFileEffectPresets(files: ReadonlyArray<{ name: string; data: Record<string, unknown> }>): void {
  fromFiles.clear();
  for (const { name, data } of files) {
    if (!NAME.test(name) || name in EFFECT_BUILTIN) continue;
    fromFiles.set(name, { label: presetLabel(data.label, name), values: mergeEffect(EFFECT_NONE, data) });
  }
}

export function fileEffectPresets(): Array<{ name: string; label: string; labels?: Record<string, string> }> {
  return [...fromFiles].map(([name, p]) => presetListing(name, p.label));
}

/**
 * Color matrix (`values` of SVG `feColorMatrix`, 4 rows × 5 columns), or `null` if no color.
 *
 * Takes each pixel's luminance (Rec. 709 weights) and paints `tintColor` with that brightness, like a monochrome
 * phosphor: white becomes `tintColor`, black stays black. `tint` blends this with the identity matrix. Alpha is
 * untouched, so transparent areas stay transparent (a background image is not tinted).
 */
export function tintMatrix(values: Pick<EffectValues, "tint" | "tintColor">): string | null {
  const s = values.tint;
  if (!(s > 0)) return null;
  const hex = COLOR.test(values.tintColor) ? values.tintColor : EFFECT_NONE.tintColor;
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const w = [0.2126, 0.7152, 0.0722];
  const rows = c.map((ci, row) => [
    ...w.map((wj, col) => (1 - s) * (row === col ? 1 : 0) + s * ci * wj),
    0,
    0,
  ]);
  const fmt = (n: number) => String(Math.round(n * 10000) / 10000);
  return [...rows, [0, 0, 0, 1, 0]].map((r) => r.map(fmt).join(" ")).join("  ");
}

// ── Drawing color with CSS built-in filters ──
// Applying the `tintMatrix` matrix as an SVG filter (`filter: url(#…)`) does not reach GPU-composited layers
// (xterm's WebGL canvas) on Linux WebKitGTK, so no color appears. CSS built-in functions (`grayscale()`,
// `sepia()`, ...) do reach them, so a chain of them approximates the same matrix. Each is a 3×3 color matrix
// (formulas from Filter Effects), so the parameters are searched numerically (Nelder–Mead). Only chains whose
// intermediate values stay within 0–1 count, so implementations that clamp per function and ones that collapse
// into one matrix give the same color.

type Mat3 = number[][];
type Rgb = number[];

/** One step of the chain (CSS function name and amount). */
export type FilterStep = [fn: "grayscale" | "sepia" | "saturate" | "hue-rotate" | "brightness", amount: number];

function stepMatrix([fn, a]: FilterStep): Mat3 {
  const g = 1 - a;
  switch (fn) {
    case "grayscale":
      return [
        [0.2126 + 0.7874 * g, 0.7152 - 0.7152 * g, 0.0722 - 0.0722 * g],
        [0.2126 - 0.2126 * g, 0.7152 + 0.2848 * g, 0.0722 - 0.0722 * g],
        [0.2126 - 0.2126 * g, 0.7152 - 0.7152 * g, 0.0722 + 0.9278 * g],
      ];
    case "sepia":
      return [
        [0.393 + 0.607 * g, 0.769 - 0.769 * g, 0.189 - 0.189 * g],
        [0.349 - 0.349 * g, 0.686 + 0.314 * g, 0.168 - 0.168 * g],
        [0.272 - 0.272 * g, 0.534 - 0.534 * g, 0.131 + 0.869 * g],
      ];
    case "saturate":
      return [
        [0.213 + 0.787 * a, 0.715 - 0.715 * a, 0.072 - 0.072 * a],
        [0.213 - 0.213 * a, 0.715 + 0.285 * a, 0.072 - 0.072 * a],
        [0.213 - 0.213 * a, 0.715 - 0.715 * a, 0.072 + 0.928 * a],
      ];
    case "hue-rotate": {
      const r = (a * Math.PI) / 180;
      const c = Math.cos(r);
      const s = Math.sin(r);
      return [
        [0.213 + 0.787 * c - 0.213 * s, 0.715 - 0.715 * c - 0.715 * s, 0.072 - 0.072 * c + 0.928 * s],
        [0.213 - 0.213 * c + 0.143 * s, 0.715 + 0.285 * c + 0.14 * s, 0.072 - 0.072 * c - 0.283 * s],
        [0.213 - 0.213 * c - 0.787 * s, 0.715 - 0.715 * c + 0.715 * s, 0.072 + 0.928 * c + 0.072 * s],
      ];
    }
    case "brightness":
      return [
        [a, 0, 0],
        [0, a, 0],
        [0, 0, a],
      ];
  }
}

const mul = (m: Mat3, x: Rgb): Rgb => m.map((row) => row[0] * x[0] + row[1] * x[1] + row[2] * x[2]);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Apply a chain to one color. `clampEachStep` true clamps to 0–1 per function (as specified); false collapses.
 * `overflow` accumulates (sum of squares) how far intermediate values went out of range.
 */
export function applyFilterSteps(steps: FilterStep[], rgb: Rgb, clampEachStep = true, overflow?: { sum: number }): Rgb {
  let x = rgb;
  for (const step of steps) {
    x = mul(stepMatrix(step), x);
    if (overflow) for (const v of x) overflow.sum += v < 0 ? v * v : v > 1 ? (v - 1) * (v - 1) : 0;
    if (clampEachStep) x = x.map(clamp01);
  }
  return clampEachStep ? x : x.map(clamp01);
}

/** The 3×3 part of a matrix (the 4×5 string of `tintMatrix`). */
function matrixOf(values: string): Mat3 {
  const rows = values.split("  ").map((r) => r.split(" ").map(Number));
  return rows.slice(0, 3).map((r) => r.slice(0, 3));
}

/** Color samples: grays from black to white, primaries, mixes, and colors common in terminals. */
const SAMPLES: Rgb[] = [
  [1, 1, 1], [0.75, 0.75, 0.75], [0.5, 0.5, 0.5], [0.25, 0.25, 0.25],
  [1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1],
  [0.8, 0.3, 0.2], [0.2, 0.6, 0.9], [0.4, 0.8, 0.4], [0.9, 0.7, 0.3],
];

type Params = [gray: number, pre: number, sepia: number, hue: number, sat: number, post: number];

function stepsOf([gray, pre, sepia, hue, sat, post]: Params): FilterStep[] {
  return [
    ["grayscale", clamp01(gray)],
    ["brightness", clamp01(pre)],
    ["sepia", clamp01(sepia)],
    ["hue-rotate", hue],
    ["saturate", Math.min(20, Math.max(0, sat))],
    ["brightness", Math.min(4, Math.max(0, post))],
  ];
}

function cost(p: Params, target: Mat3): number {
  const steps = stepsOf(p);
  const overflow = { sum: 0 };
  let err = 0;
  for (const x of SAMPLES) {
    const want = mul(target, x).map(clamp01);
    const got = applyFilterSteps(steps, x, false, overflow);
    for (let i = 0; i < 3; i++) err += (got[i] - want[i]) ** 2;
  }
  // Do not darken too much midway (implementations keeping 8 bits per step lose gradations between darkening
  // and restoring).
  const dim = Math.max(0, 0.5 - clamp01(p[1]));
  return err + 4 * overflow.sum + 0.02 * dim * dim;
}

/** Nelder–Mead. No randomness, so the same color always gives the same chain. */
function minimize(start: Params, target: Mat3, steps: number[], iterations = 500): { p: Params; cost: number } {
  const n = start.length;
  let simplex: Params[] = [start, ...start.map((_, i) => start.map((v, j) => (i === j ? v + steps[i] : v)) as Params)];
  let costs = simplex.map((p) => cost(p, target));
  const blend = (a: Params, b: Params, t: number) => a.map((v, i) => v + t * (b[i] - v)) as Params;
  for (let it = 0; it < iterations; it++) {
    const order = costs.map((_, i) => i).sort((a, b) => costs[a] - costs[b]);
    simplex = order.map((i) => simplex[i]);
    costs = order.map((i) => costs[i]);
    const centroid = simplex.slice(0, n).reduce((acc, p) => acc.map((v, i) => v + p[i] / n), new Array(n).fill(0)) as Params;
    const worst = simplex[n];
    const reflected = blend(centroid, worst, -1);
    const cr = cost(reflected, target);
    if (cr < costs[0]) {
      const expanded = blend(centroid, worst, -2);
      const ce = cost(expanded, target);
      [simplex[n], costs[n]] = ce < cr ? [expanded, ce] : [reflected, cr];
    } else if (cr < costs[n - 1]) {
      [simplex[n], costs[n]] = [reflected, cr];
    } else {
      const contracted = blend(centroid, worst, 0.5);
      const cc = cost(contracted, target);
      if (cc < costs[n]) {
        [simplex[n], costs[n]] = [contracted, cc];
      } else {
        simplex = simplex.map((p) => blend(simplex[0], p, 0.5));
        costs = simplex.map((p) => cost(p, target));
      }
    }
  }
  const best = costs.indexOf(Math.min(...costs));
  return { p: simplex[best], cost: costs[best] };
}

const filterCache = new Map<string, FilterStep[] | null>();

/** Color chain (CSS built-in filter functions only) approximating the color of `tintMatrix`. `null` if no color. */
export function tintFilterSteps(values: Pick<EffectValues, "tint" | "tintColor">): FilterStep[] | null {
  const matrix = tintMatrix(values);
  if (matrix === null) return null;
  const cached = filterCache.get(matrix);
  if (cached !== undefined) return cached;
  const target = matrixOf(matrix);
  const s = clamp01(values.tint);
  let best: { p: Params; cost: number } | null = null;
  for (const hue of [0, 90, 180, 270]) {
    let r = minimize([s, 0.7, 1, hue, 3, 1.4], target, [0.1, 0.1, 0.1, 40, 1, 0.3]);
    r = minimize(r.p, target, [0.05, 0.05, 0.05, 10, 0.5, 0.1]); // refine once more with smaller steps
    if (!best || r.cost < best.cost) best = r;
  }
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const steps = stepsOf(best!.p).map(([fn, a]) => [fn, round(a)] as FilterStep);
  filterCache.set(matrix, steps);
  return steps;
}

/** Chain as a CSS `filter` value. */
export function filterCss(steps: FilterStep[]): string {
  return steps.map(([fn, a]) => (fn === "hue-rotate" ? `${fn}(${a}deg)` : `${fn}(${a})`)).join(" ");
}

/** The part of the page root (`<html>`) this touches. */
export interface EffectRoot {
  dataset: DOMStringMap;
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  /** Apply color (a CSS `filter` value; `null` removes). Does nothing where there is no screen. */
  setTint?(filter: string | null): void;
}

const TINT_VAR = "--effect-tint-filter";

/** The page root; where there is no screen (tests), a root that draws nothing. */
function pageRoot(): EffectRoot {
  const el = typeof document !== "undefined" ? document.documentElement : undefined;
  if (el?.dataset && el.style) {
    const setTint = (filter: string | null) => {
      if (filter === null) {
        delete el.dataset.effectTint;
        el.style.removeProperty(TINT_VAR);
        return;
      }
      el.style.setProperty(TINT_VAR, filter);
      el.dataset.effectTint = "";
    };
    return { dataset: el.dataset, style: el.style, setTint };
  }
  return { dataset: {} as DOMStringMap, style: { setProperty() {}, removeProperty() {} } };
}

function tintCss(values: EffectValues): string | null {
  const steps = tintFilterSteps(values);
  return steps ? filterCss(steps) : null;
}

function paint(root: EffectRoot, name: string, values: EffectValues): void {
  root.dataset.effect = name;
  for (const key of Object.keys(CSS_VAR) as Array<keyof typeof CSS_VAR>) {
    const [prop, unit] = CSS_VAR[key];
    root.style.setProperty(prop, `${values[key]}${unit}`);
  }
  root.setTint?.(tintCss(values));
}

/** Apply the configured value to the screen. Overlay nothing when off or unknown (the plugin providing that
 *  preset is not running). */
export function applyEffect(name: unknown, root: EffectRoot = pageRoot()): void {
  const values = effectValuesOf(name);
  if (values) {
    paint(root, name as string, values);
    return;
  }
  delete root.dataset.effect;
  for (const [prop] of Object.values(CSS_VAR)) root.style.removeProperty(prop);
  root.setTint?.(null);
}

/** Temporarily overlaid values (`argotty.effect.pulse`). `base` is the current setting (nothing if off). */
export function pulsedEffect(name: unknown, values: unknown): EffectValues {
  return mergeEffect(effectValuesOf(name) ?? EFFECT_NONE, values);
}

/** Apply `values` over the current setting (the caller restores with `applyEffect`). */
export function applyEffectPulse(name: unknown, values: unknown, root: EffectRoot = pageRoot()): void {
  paint(root, typeof name === "string" && name ? name : "pulse", pulsedEffect(name, values));
}
