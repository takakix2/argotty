// pluginApi.ts — the entry point handed to plugins (`argotty`), and the start and end of one plugin.
//
// The names and shapes in `ArgottyApi` are a promise: once released they do not change (only additions). Plugins
// are written by people or agents and live with them, so we cannot fix them. To change something, raise
// `API_VERSION` (same number as `plugins.rs`) and do not load plugins with an older `api`. The spec is
// `docs/PLUGINS.md`.
//
// Unloading is part of the promise from the start (reload = unload everything and load again; there is one way to
// unload). Whatever a plugin registers through the entry point (event listeners, presets, temporary values) is
// remembered here and removed even if the plugin forgets to clean up. What the plugin creates itself (timers, DOM)
// is the job of the cleanup function it returns.
//
// Plugins run inside this window, so they can also reach internals directly. That is outside the promise: it
// breaks when we change internals and survives unloading.

import { onPluginEvent, type PluginEventName, type PluginEvents } from "./pluginEvents";
import {
  addEffectPreset,
  applyEffect,
  applyEffectPulse,
  pulsedEffect,
  removeEffectPresetsOf,
  type EffectValues,
} from "./effectRules";
import { addBackdropPreset, removeBackdropPresetsOf, type BackdropValues } from "./backdropRules";

export const API_VERSION = 1;
/** Maximum duration of a temporary overlay (ms). */
const MAX_PULSE_MS = 5000;

export interface ArgottyApi {
  /** Version of this entry point. */
  readonly api: number;
  /** Name of this plugin (its directory name). */
  readonly plugin: string;
  /** Screen effects (scanlines drawn over the terminal, `effectRules.ts`). */
  readonly effect: {
    /**
     * Add a preset; it appears in the "Screen effect" choices in settings. Names are lowercase letters,
     * digits and `-`. The label is one string or one per language (`{ en: "CRT", ja: "..." }`). Returns
     * `true` if added.
     */
    addPreset(name: string, values: Partial<EffectValues>, label?: string | Record<string, string>): boolean;
    /** Current overlaid values (all-zero equivalents when off). */
    values(): EffectValues;
    /** Overlay `values` on the current ones for `ms` (capped at 5 s), then return to the configured values. */
    pulse(values: Partial<EffectValues>, ms: number): void;
  };
  /** Live background (particles falling behind the text, `backdropRules.ts`). Plugins pass only values; the
   *  app draws. */
  readonly backdrop: {
    /** Add a preset to the "Live background" choices. Name and label rules as for `effect.addPreset`. Returns
     *  `true` if added. */
    addPreset(name: string, values: Partial<BackdropValues>, label?: string | Record<string, string>): boolean;
  };
  /** Listen for events (`bell` / `notify` / `cwd` / `tab`). Call the returned function to stop. */
  on<K extends PluginEventName>(name: K, fn: (payload: PluginEvents[K]) => void): () => void;
}

/** A plugin's `export default`. May return a cleanup function (or a promise of one). */
export type PluginMain = (argotty: ArgottyApi) => unknown;

/** One running plugin. */
export interface RunningPlugin {
  readonly name: string;
  /** Unload: call the plugin's cleanup and remove everything registered through the entry point. Calling
   *  twice is harmless. */
  stop(): void;
}

/** Timer of the current overlay (one per window; the latest wins). */
let pulseTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Start a plugin. If `main` throws, what it registered so far is removed before rethrowing (nothing half-done).
 * `currentEffect` returns the configured screen effect name, so later setting changes are followed.
 * `backdrop` gives the configured live background and a function to show it (`backdrop.ts`). It is not imported
 * here because showing layers pulls in the Tauri window machinery, making this untestable (tests that do not
 * show it pass nothing).
 */
export function startPlugin(
  name: string,
  main: PluginMain,
  currentEffect: () => string,
  backdrop: { current: () => string; apply: (name: string) => void } = { current: () => "", apply: () => {} },
): RunningPlugin {
  const offs = new Set<() => void>();
  let pulsing = false;
  let stopped = false;
  let cleanup: unknown;

  const api: ArgottyApi = {
    api: API_VERSION,
    plugin: name,
    effect: {
      addPreset(preset, values, label) {
        if (stopped) return false;
        const ok = addEffectPreset(preset, values, label, name);
        if (ok && currentEffect() === preset) applyEffect(preset); // apply now if the setting already points to this name
        return ok;
      },
      values() {
        return pulsedEffect(currentEffect(), null);
      },
      pulse(values, ms) {
        if (stopped) return;
        const wait = Math.min(MAX_PULSE_MS, Math.max(0, Number(ms) || 0));
        applyEffectPulse(currentEffect(), values);
        pulsing = true;
        clearTimeout(pulseTimer);
        pulseTimer = setTimeout(() => {
          pulsing = false;
          applyEffect(currentEffect());
        }, wait);
      },
    },
    backdrop: {
      addPreset(preset, values, label) {
        if (stopped) return false;
        const ok = addBackdropPreset(preset, values, label, name);
        if (ok && backdrop.current() === preset) backdrop.apply(preset); // show now if the setting already points to this name
        return ok;
      },
    },
    on(event, fn) {
      if (stopped) return () => {};
      const off = onPluginEvent(event, fn);
      offs.add(off);
      return () => {
        offs.delete(off);
        off();
      };
    },
  };

  const runCleanup = (fn: unknown): void => {
    if (typeof fn !== "function") return;
    try {
      (fn as () => void)();
    } catch (e) {
      console.warn(`[plugin] ${name}: its cleanup threw`, e);
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    runCleanup(cleanup);
    for (const off of offs) off();
    offs.clear();
    removeEffectPresetsOf(name);
    removeBackdropPresetsOf(name);
    if (pulsing) {
      clearTimeout(pulseTimer);
      pulsing = false;
    }
    applyEffect(currentEffect()); // restores both cases: the setting pointed to an added preset, or an overlay was running
    backdrop.apply(backdrop.current()); // an added live background that the setting pointed to disappears
  };

  try {
    const result = main(api);
    if (result instanceof Promise) {
      // Do not wait (a promise that never settles must not block startup). Remember the cleanup if it arrives
      // later; if already unloaded, call it right away.
      result.then(
        (fn) => (stopped ? runCleanup(fn) : void (cleanup = fn)),
        (e) => console.warn(`[plugin] ${name} failed later`, e),
      );
    } else {
      cleanup = result;
    }
  } catch (e) {
    stop();
    throw e;
  }
  return { name, stop };
}
