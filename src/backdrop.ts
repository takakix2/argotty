// backdrop.ts: a moving background behind the text: particles (petals, dots, streaks) falling slowly.
// Nothing moves by default. Sakura is built in; plugins add others as sets of values (`backdropRules.ts`).
//
// The layer is a child of `#terminal-backdrop`, above the background picture and below the scrim, which
// dims it enough to keep text readable. Motion is CSS animation of `transform` and `opacity` only, so it
// is composited. This module only adds and removes the layer; while it moves, the terminal is made
// transparent (`refreshTerminalTransparency`).
//
// It pauses when the window is hidden, is not shown under `prefers-reduced-motion`, and is removed when
// set to "none".

import { refreshTerminalTransparency, syncBackgroundImage } from "./backgroundImage";
import { isTerminalTransparent, setBackdropMotionActive } from "./themes";
import { activeBackdrop, backdropSeed, backdropValuesOf, particleLayout, sceneOf } from "./backdropRules";

export { BACKDROPS } from "./backdropRules";

const LAYER_ID = "backdrop-motion";
let lastName: unknown = "";
let listening = false;
let sceneImage: string | undefined;

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function syncPaused(): void {
  document.getElementById(LAYER_ID)?.classList.toggle("paused", document.hidden);
}

/** Applies a scene (photo and dimming, `Scene`). With reduced motion nothing falls, but the photo still shows. */
function applyScene(host: HTMLElement, name: unknown): void {
  const scene = sceneOf(name);
  const dim = scene?.dim;
  host.toggleAttribute("data-scene-dim", dim !== undefined);
  if (dim === undefined) host.style.removeProperty("--scene-dim");
  else host.style.setProperty("--scene-dim", String(dim));
  if (scene?.image === sceneImage) return;
  sceneImage = scene?.image;
  void syncBackgroundImage();
}

/** Applies the setting to the screen. Does nothing in windows without a background layer (the settings window). */
export function applyBackdrop(name: unknown): void {
  lastName = name;
  const host = typeof document !== "undefined" ? document.getElementById("terminal-backdrop") : null;
  if (!host) return;
  if (!listening) {
    listening = true;
    document.addEventListener("visibilitychange", syncPaused);
    // Follow the OS "reduce motion" setting even when it is changed while open.
    matchMedia?.("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => applyBackdrop(lastName));
  }
  applyScene(host, name);
  const want = activeBackdrop(name, reducedMotion());
  const values = want ? backdropValuesOf(want) : null;
  const layer = document.getElementById(LAYER_ID);
  // Do not recreate the same thing (particles would restart from the top). Redraw if a plugin re-added the
  // same name with other values.
  const key = values ? `${want}:${JSON.stringify(values)}` : "";
  if (layer && layer.dataset.backdrop === key) return;
  layer?.remove();

  const before = isTerminalTransparent();
  setBackdropMotionActive(values !== null);
  refreshTerminalTransparency(before);
  if (!want || !values) return;

  const el = document.createElement("div");
  el.id = LAYER_ID;
  // The shape is a class (`shape-petal` / `shape-dot` / `shape-streak`) and the colour a variable.
  // `backdrop-<name>` is for the built-in sakura's shades.
  el.className = `backdrop-motion shape-${values.shape} backdrop-${want}`;
  el.dataset.backdrop = key;
  el.style.setProperty("--color", values.color);
  el.setAttribute("aria-hidden", "true");
  for (const p of particleLayout(values, backdropSeed(want))) {
    const petal = document.createElement("i");
    petal.className = "particle";
    const s = petal.style;
    s.setProperty("--x", `${p.x.toFixed(2)}%`);
    s.setProperty("--size", `${p.size.toFixed(1)}px`);
    s.setProperty("--duration", `${p.duration.toFixed(2)}s`);
    s.setProperty("--delay", `${p.delay.toFixed(2)}s`);
    s.setProperty("--drift", `${p.drift.toFixed(0)}px`);
    s.setProperty("--spin", `${p.spin.toFixed(0)}deg`);
    s.setProperty("--opacity", p.opacity.toFixed(2));
    el.appendChild(petal);
  }
  host.appendChild(el);
  syncPaused();
}
