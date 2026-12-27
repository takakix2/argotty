// backdropRules.ts: the part of the moving background behind the text that does not touch the screen: presets
// (sets of values), particle layout and whether to show it. The DOM layer is in `backdrop.ts`. Nothing is
// imported, so tests call it directly (split like `effectRules.ts`).
//
// Same shape as screen effects: a preset is data (a set of values) and the app does the drawing. Only a simple
// one (sakura) is built in; others come from files (`presetFiles.ts`) or plugins (`argotty.backdrop` in
// `pluginApi.ts`). Snow and rain are sample files (`docs/effects/snow.toml` / `rain.toml`).
// The value fields and their shapes are a contract (`docs/PLUGINS.md`): once released, only add.

/** Particle shapes, which also set the motion: petal drifts and spins, dot sways sideways, streak falls
 *  straight. */
export const BACKDROP_SHAPES = ["petal", "dot", "streak"] as const;
export type BackdropShape = (typeof BACKDROP_SHAPES)[number];

/** A value with a range (min, max), picked per particle. */
export type Span = [number, number];

/** The values that define one live background. */
export interface BackdropValues {
  shape: BackdropShape;
  /** Particle colour (`#rrggbb`). */
  color: string;
  /** Number of particles. */
  count: number;
  /** Size (px). For streaks, the length. */
  size: Span;
  /** Time to fall from top to bottom (seconds). */
  duration: Span;
  /** Sideways drift while falling (px, negative is left). For dots, the sway width. Unused by streaks. */
  drift: Span;
  /** Rotation while falling (degrees), direction chosen per particle. Petals only. */
  spin: Span;
  /** Opacity. */
  opacity: Span;
}

/** Ranges of the numeric fields; out-of-range numbers are clamped. All stay "behind the text and not
 *  distracting" (opacity up to 0.8). */
const COUNT_RANGE: Span = [1, 60];
const SPAN_RANGE: Record<"size" | "duration" | "drift" | "spin" | "opacity", Span> = {
  size: [1, 40],
  duration: [0.3, 60],
  drift: [-300, 300],
  spin: [0, 1080],
  opacity: [0, 0.8],
};

/** Shape of a colour. Anything else is dropped (no arbitrary strings reach CSS). */
const COLOR = /^#[0-9a-fA-F]{6}$/;

/** Base for fields a plugin omits (white dots falling slowly). */
export const BACKDROP_BASE: BackdropValues = {
  shape: "dot",
  color: "#ffffff",
  count: 20,
  size: [3, 5],
  duration: [12, 20],
  drift: [0, 0],
  spin: [0, 0],
  opacity: [0.3, 0.5],
};

/** Built-in presets. The name is the settings value (display name in the dictionary,
 *  `settings.backdrop.<name>`). */
export const BACKDROP_BUILTIN: Record<string, BackdropValues> = {
  // Sakura: slow, fluttering and spinning. The petals' shading is in CSS (`.backdrop-sakura`).
  sakura: {
    shape: "petal",
    color: "#f9b8cf",
    count: 14,
    size: [7, 13],
    duration: [14, 24],
    drift: [-120, 120],
    spin: [180, 540],
    opacity: [0.3, 0.55],
  },
};

/** Built-in names (in the order of the settings list). */
export const BACKDROPS = Object.keys(BACKDROP_BUILTIN);

/** Layout seeds of the built-ins (fixed so that sakura always falls in the same places). Added ones derive
 *  theirs from the name. */
const BUILTIN_SEED: Record<string, number> = { sakura: 0x5a6b };

/** What shows when the switch is first turned on (nothing chosen yet). */
export const BACKDROP_FIRST = "sakura";

/** Takes the fields of `values` over `base`. Misshapen or unknown fields are ignored and numbers clamped
 *  (like `mergeEffect`). */
export function mergeBackdrop(base: BackdropValues, values: unknown): BackdropValues {
  const out: BackdropValues = { ...base, size: [...base.size], duration: [...base.duration], drift: [...base.drift], spin: [...base.spin], opacity: [...base.opacity] };
  if (typeof values !== "object" || values === null) return out;
  const v = values as Record<string, unknown>;
  if (typeof v.shape === "string" && (BACKDROP_SHAPES as readonly string[]).includes(v.shape)) out.shape = v.shape as BackdropShape;
  if (typeof v.color === "string" && COLOR.test(v.color)) out.color = v.color.toLowerCase();
  if (typeof v.count === "number" && Number.isFinite(v.count)) out.count = Math.round(clamp(v.count, COUNT_RANGE));
  for (const key of Object.keys(SPAN_RANGE) as Array<keyof typeof SPAN_RANGE>) {
    const span = spanOf(v[key], SPAN_RANGE[key]);
    if (span) out[key] = span;
  }
  return out;
}

function clamp(n: number, [lo, hi]: Span): number {
  return Math.min(hi, Math.max(lo, n));
}

/** Fits `[min, max]` (or a single number, no spread) into the range, swapping if reversed. `null` if misshapen. */
function spanOf(raw: unknown, range: Span): Span | null {
  const pair = typeof raw === "number" ? [raw, raw] : raw;
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const [a, b] = pair;
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  const lo = clamp(Math.min(a, b), range);
  const hi = clamp(Math.max(a, b), range);
  return [lo, hi];
}

import { presetLabel, presetListing, type PresetLabel } from "./effectRules";

/** Presets added by plugins (only while the plugin runs). `owner` is the plugin that added it. */
const added = new Map<string, { label: PresetLabel; values: BackdropValues; owner: string }>();

/** Allowed preset names (also written to the settings file; same as for screen effects). */
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Adds a preset. Returns `false` without adding if the name is malformed, a built-in's, or added by another
 *  plugin. The same plugin adding the same name again replaces it. */
export function addBackdropPreset(name: string, values: unknown, label?: unknown, owner = ""): boolean {
  if (typeof name !== "string" || !NAME.test(name) || name in BACKDROP_BUILTIN) return false;
  const held = added.get(name);
  if (held && held.owner !== owner) return false;
  added.set(name, { label: presetLabel(label, name), values: mergeBackdrop(BACKDROP_BASE, values), owner });
  return true;
}

/** Removes the presets a plugin added (when it is unloaded). */
export function removeBackdropPresetsOf(owner: string): void {
  for (const [name, p] of added) if (p.owner === owner) added.delete(name);
}

/** Removes all added presets (for tests). */
export function clearAddedBackdropPresets(): void {
  added.clear();
}

/** Names and display names of added presets (for the settings list). */
export function addedBackdropPresets(): Array<{ name: string; label: string; labels?: Record<string, string> }> {
  return [...added].map(([name, p]) => presetListing(name, p.label));
}

/** The values of the named preset. `null` for an unknown name. */
export function backdropValuesOf(name: unknown): BackdropValues | null {
  if (typeof name !== "string") return null;
  return BACKDROP_BUILTIN[name] ?? fromFiles.get(name)?.values ?? added.get(name)?.values ?? null;
}

/** Scenery: a photo and its dimming paired with the falling particles. Only files can set it (not part of the
 *  plugin contract). */
export interface Scene {
  /** Photo name (in `argotty/backgrounds/`). While present it replaces the photo chosen in settings. */
  image?: string;
  /** How much the background colour covers the photo (0 to 1). While present it replaces the settings'
   *  dimming; particles are not covered. */
  dim?: number;
}

/** Takes `image` / `dim`; `null` if neither (particles only). Rust (`name_ok`) checks that the name stays in
 *  the folder. */
export function sceneFrom(data: Record<string, unknown>): Scene | null {
  const scene: Scene = {};
  if (typeof data.image === "string" && data.image) scene.image = data.image;
  if (typeof data.dim === "number" && Number.isFinite(data.dim)) scene.dim = clamp(data.dim, [0, 1]);
  return scene.image === undefined && scene.dim === undefined ? null : scene;
}

/** File presets (`$ARGOTTY_SPACE/argotty/effects/`, `presetFiles.ts`). Looked up before plugin ones of the
 *  same name. */
const fromFiles = new Map<string, { label: PresetLabel; values: BackdropValues; scene: Scene | null }>();

/** The scenery of the named preset. `null` for built-ins, plugin ones and unknown names. */
export function sceneOf(name: unknown): Scene | null {
  return typeof name === "string" ? (fromFiles.get(name)?.scene ?? null) : null;
}

/** Replaces all file presets. Malformed names and built-in names are left out. */
export function setFileBackdropPresets(files: ReadonlyArray<{ name: string; data: Record<string, unknown> }>): void {
  fromFiles.clear();
  for (const { name, data } of files) {
    if (!NAME.test(name) || name in BACKDROP_BUILTIN) continue;
    fromFiles.set(name, { label: presetLabel(data.label, name), values: mergeBackdrop(BACKDROP_BASE, data), scene: sceneFrom(data) });
  }
}

export function fileBackdropPresets(): Array<{ name: string; label: string; labels?: Record<string, string> }> {
  return [...fromFiles].map(([name, p]) => presetListing(name, p.label));
}

/** One particle (passed to CSS variables as is). */
export interface Particle {
  /** Horizontal position (%). */
  x: number;
  size: number;
  duration: number;
  /** Start offset (seconds, negative), so particles are spread over the screen from the start. */
  delay: number;
  drift: number;
  spin: number;
  opacity: number;
}

/** A small random generator giving the same sequence for the same seed (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Layout seed from a name (FNV-1a). Built-ins use fixed numbers. */
export function backdropSeed(name: string): number {
  if (name in BUILTIN_SEED) return BUILTIN_SEED[name];
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Particle layout. The same `seed` gives the same layout (testable, and nothing jumps when the window reopens). */
export function particleLayout(values: BackdropValues, seed: number): Particle[] {
  const r = random(seed);
  const between = ([lo, hi]: Span) => lo + (hi - lo) * r();
  const count = values.count;
  return Array.from({ length: count }, (_, i) => {
    const duration = between(values.duration);
    return {
      x: ((i + r()) / count) * 100, // spread evenly across (no clumps)
      size: between(values.size),
      duration,
      delay: -between([0, duration]),
      drift: between(values.drift),
      spin: between(values.spin) * (r() < 0.5 ? -1 : 1),
      opacity: between(values.opacity),
    };
  });
}

/** The name of the live background to show, from switch and choice. `""` when off (same shape as
 *  `activeEffect` in `effectRules.ts`). */
export function chosenBackdrop(settings: { backdropEnabled: boolean; backdrop: string }): string {
  return settings.backdropEnabled ? settings.backdrop || BACKDROP_FIRST : "";
}

/** The background to show for a settings value. `null` (show nothing) for unknown names (plugin not running)
 *  or with reduced motion. */
export function activeBackdrop(name: unknown, reducedMotion: boolean): string | null {
  if (reducedMotion) return null;
  return backdropValuesOf(name) ? (name as string) : null;
}
