import { invoke } from "@tauri-apps/api/core";
// Read as a namespace, so loading does not fail when a test replaces only part of `@tauri-apps/api/event`
// (bun's mocks span test files).
import * as tauriEvent from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * The window size at startup: remembered whenever the window is resized, unless maximized, fullscreen or
 * minimized. Settings show it and can reset it. The default size is stored as no entry.
 *
 * It is saved in pixels under `[window]` in `~/.argo/state.toml` (`ui_state.rs`), and applied after the
 * page has loaded, because sizing before the window is shown is wrong on Wayland.
 *
 * Settings are a separate window, so the main window does the remembering (`rememberSizeOnResize`) and
 * is the one that reset resizes.
 */

const DEFAULT_W = 1024; // tauri.conf's default (factory)
const DEFAULT_H = 720;
/** Where older versions stored it. Carried into `state.toml` once at startup, then removed
 *  (`carryOverFromLocalStorage`). */
const LEGACY_KEY = "hsh-startup-size";

export interface StartupSize {
  w: number;
  h: number;
  /** The selected pane's grid when remembered (the `87 × 24` flashed in the middle). Display only:
   *  startup restores w / h. Values from older versions lack it. */
  cols?: number;
  rows?: number;
}

/** The text shown in settings (pure): with a grid, `withGrid` (e.g. `{cols} × {rows} ({w} × {h} px)`, per
 *  language), else `1024 × 1218 px`. */
export function sizeLabel(s: StartupSize, withGrid: string): string {
  if (!s.cols || !s.rows) return `${s.w} × ${s.h} px`;
  const v: Record<string, number> = { cols: s.cols, rows: s.rows, w: s.w, h: s.h };
  return withGrid.replace(/\{(cols|rows|w|h)\}/g, (_, k: string) => String(v[k]));
}

/** The size to remember → the value for `state.toml` (null = same as default, remove the entry). Pure. */
export function sizeToRemember(s: StartupSize): StartupSize | null {
  if (s.w === DEFAULT_W && s.h === DEFAULT_H) return null;
  return s.cols && s.rows ? { w: s.w, h: s.h, cols: s.cols, rows: s.rows } : { w: s.w, h: s.h };
}

/** The value an older version left in localStorage (null if unreadable). Pure (takes the string). */
export function parseLegacy(raw: string | null): StartupSize | null {
  try {
    const s = JSON.parse(raw ?? "");
    if (s && typeof s.w === "number" && typeof s.h === "number") {
      const grid = typeof s.cols === "number" && typeof s.rows === "number" ? { cols: s.cols, rows: s.rows } : {};
      return { w: Math.round(s.w), h: Math.round(s.h), ...grid };
    }
  } catch {
    /* none */
  }
  return null;
}

async function setWindowPx(w: number, h: number): Promise<void> {
  try {
    // A window larger than the screen pushes the controls / settings off screen: Rust clamps (monitor info
    // needs no permission and is reliable).
    await invoke("resize_window_clamped", { w, h });
  } catch (e) {
    console.warn("[size] window resize failed", e);
  }
}

/** Event telling the settings window the remembered size (the value is sent along).
 *  The `storage` event did not reach other windows on WebKitGTK. */
const SIZE_EVENT = "startup-size-changed";

async function remember(s: StartupSize | null): Promise<void> {
  const size = s === null ? null : sizeToRemember(s);
  await invoke("remember_window_size", { size }).catch((e: unknown) => console.warn("[size] remember failed", e));
  void tauriEvent.emit?.(SIZE_EVENT, size).catch(() => {});
}

/** Once at startup (main window): moves a size older versions kept in localStorage into `state.toml` and
 *  removes it. If `state.toml` has none yet, move and apply it (`applyStartupSize` read before it
 *  existed). */
export async function carryOverFromLocalStorage(): Promise<void> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LEGACY_KEY);
  } catch {
    return;
  }
  if (raw === null) return;
  const legacy = parseLegacy(raw);
  const already = await invoke<StartupSize | null>("startup_window_size").catch(() => null);
  if (legacy && !already) {
    await remember(legacy);
    await setWindowPx(legacy.w, legacy.h);
  }
  localStorage.removeItem(LEGACY_KEY);
}

/** Once at startup (main window, after terminals are drawn): sizes the window to the remembered size
 *  (`state.toml`). Not applied before the window shows (Rust setup): on Wayland (GNOME), `set_size` before
 *  showing came out smaller and passing it at creation came out taller, so it shrank / grew on every
 *  re-remember. Applied after showing it does not drift (so it opens at the default size once and then
 *  moves). */
export async function applyStartupSize(): Promise<void> {
  // On Linux Rust has already applied it before showing (with GTK, `window_size.rs`): this call does nothing.
  await invoke("apply_startup_window_size").catch((e: unknown) => console.warn("[size] apply failed", e));
}

/** Settings window: `f` when the remembered size changes (null = default). */
export function onStartupSizeChanged(f: (s: StartupSize | null) => void): void {
  void tauriEvent.listen?.<StartupSize | null>(SIZE_EVENT, (e) => f(e.payload)).catch(() => {});
}

/** Debounce of the auto save (dragging fires dozens of times; save once after it stops). */
const SAVE_AFTER_MS = 500;

/** Once in the main window (install after the startup carry-over). */
export async function rememberSizeOnResize(grid: () => { cols: number; rows: number } | null = () => null): Promise<void> {
  const win = getCurrentWindow();
  let timer: number | undefined;
  const save = async (): Promise<void> => {
    try {
      // Let Rust measure: the same ruler as applying (on Linux it asks GTK, `window_size.rs`). The page's
      // `innerSize()` includes shadow and border on Wayland, drifting on every re-remember. Null while
      // maximized etc.
      const size = await invoke<[number, number] | null>("main_window_size");
      if (!size) return;
      // Read the grid after the terminal has fitted (saving is 500ms after it stops, so fit is done).
      await remember({ w: size[0], h: size[1], ...(grid() ?? {}) });
    } catch (e) {
      console.warn("[size] remember failed", e);
    }
  };
  const saveSoon = (): void => {
    if (timer !== undefined) window.clearTimeout(timer);
    timer = window.setTimeout(() => void save(), SAVE_AFTER_MS);
  };
  await win.onResized(saveSoon);
  // Widening or toggling the board changes the terminal's grid at the same window size: re-remember so the
  // grid shown in settings matches. Watched via the terminal container's size.
  const container = document.getElementById("terminal-container");
  if (container && typeof ResizeObserver !== "undefined") new ResizeObserver(saveSoon).observe(container);
}

/** Resets to the default size (forgets the remembered one and moves the main window). */
export async function resetStartupSize(): Promise<void> {
  await remember(null);
  await setWindowPx(DEFAULT_W, DEFAULT_H);
}

/** The current startup size shown in settings. Null if none is remembered (= default). */
export async function savedStartupSize(): Promise<StartupSize | null> {
  const s = await invoke<StartupSize | null>("startup_window_size").catch(() => null);
  return s ?? null;
}
