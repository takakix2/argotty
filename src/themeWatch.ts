// themeWatch.ts — watches `$ARGOTTY_SPACE/argotty/themes/` (and `…/profiles/`, `watchProfiles`) and reloads and
// repaints when a theme file changes, so a window's colors change as soon as a file is written (e.g. by an agent).
// Same kind of polling as the board (`board.ts` checks `BOARD.md` every 0.5 s): once a second, only while the
// window is in front (a background window catches up on the first tick after it comes forward). Only stamps
// (names, sizes, mtimes) are compared; contents are not read.
import { invoke } from "@tauri-apps/api/core";
import { currentSettings, reloadUserThemes } from "./themes";
import { adoptConfig, reapplyHere } from "./configBus";
import { loadPresetFiles } from "./presetFiles";
type Settings = typeof currentSettings;

const TICK_MS = 1000;

/** Whether the stamp changed. The first call only remembers it (the files were just read at startup). */
export class StampWatch {
  private last: string | null = null;
  changed(stamp: string): boolean {
    const moved = this.last !== null && stamp !== this.last;
    this.last = stamp;
    return moved;
  }
}

/** Call once at startup (both the main and settings windows). */
export function watchUserThemes(): void {
  const watch = new StampWatch();
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy || !document.hasFocus()) return;
    busy = true;
    try {
      if (watch.changed(await invoke<string>("user_themes_stamp"))) {
        await reloadUserThemes();
        reapplyHere();
      }
    } catch (e) {
      console.warn("[themes] could not watch $ARGOTTY_SPACE/argotty/themes", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  window.setInterval(() => void tick(), TICK_MS);
}

/**
 * Watch the profiles directory (`$ARGOTTY_SPACE/argotty/profiles/`) the same way. On change, rebuild the list
 * (`onList`); the main window (`reconcile`) also re-applies the selected profile's file to the appearance
 * (`profiles_reconcile`: right after its own save the values are equal so nothing happens; a deleted file
 * falls back to the default). Only the main window reconciles, so it is not broadcast twice.
 */
export function watchProfiles(opts: { reconcile: boolean; onList?: () => void }): void {
  const watch = new StampWatch();
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy || !document.hasFocus()) return;
    busy = true;
    try {
      if (watch.changed(await invoke<string>("profiles_stamp"))) {
        if (opts.reconcile) adoptConfig(await invoke<Settings>("profiles_reconcile"));
        opts.onList?.();
      }
    } catch (e) {
      console.warn("[profiles] could not watch $ARGOTTY_SPACE/argotty/profiles", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  window.setInterval(() => void tick(), TICK_MS);
}

/** The screen effect and live backdrop preset directory (`…/effects/`, `presetFiles.ts`). Read on the first
 *  tick, reloaded and re-applied on change. */
export function watchPresetFiles(): void {
  let last: string | null = null;
  let busy = false;
  const tick = async (): Promise<void> => {
    if (busy || (last !== null && !document.hasFocus())) return;
    busy = true;
    try {
      const stamp = await invoke<string>("effect_files_stamp");
      if (stamp !== last) {
        await loadPresetFiles();
        last = stamp;
        reapplyHere();
      }
    } catch (e) {
      console.warn("[effects] could not watch $ARGOTTY_SPACE/argotty/effects", e);
    } finally {
      busy = false;
    }
  };
  void tick();
  window.setInterval(() => void tick(), TICK_MS);
}
