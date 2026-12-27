import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentSettings, THEMES, loadUserThemes } from "./themes";
import { USER_THEME_PREFIX } from "./userThemes";
import { syncSoon } from "./cloudSync";

/**
 * How settings are applied. Instead of the settings UI touching terminals directly, config is broadcast and each
 * window subscribes and applies it.
 *
 * The settings UI only needs to know its own window, so the path is the same with one window or several (the basis
 * for putting settings in a separate window).
 *
 * - `commitConfig()`: persist (to config.toml) and broadcast to other windows
 * - `previewConfig()`: do not persist, only broadcast (live look while dragging)
 * - `subscribeConfig()`: receive changes made by other windows and apply them
 *
 * The window that made the change applies it synchronously itself (Rust excludes it with emit_filter). Applying
 * the echo again would apply twice, and be wasted work while dragging.
 */

type Settings = typeof currentSettings;

const appliers: Array<() => void> = [];

/** Register what to do when config arrives from another window (main window: apply to terminals; settings
 *  window: sync the form). */
export function onConfigFromOtherWindow(apply: () => void): void {
  appliers.push(apply);
}

/** Re-apply the current settings to this window (when a theme file changes, `themeWatch.ts`); same path as
 *  config from another window. */
export function reapplyHere(): void {
  for (const apply of appliers) apply();
}

/** Apply settings returned by Rust to this window, the same way as ones from another window (when a profile
 *  is picked, `profilePage.ts`). */
export function adoptConfig(cfg: Settings): void {
  adopt(cfg);
}

function adopt(cfg: Settings): void {
  Object.assign(currentSettings, cfg);
  for (const apply of appliers) apply();
  // The settings window picked a theme (`$ARGOTTY_SPACE/argotty/themes/`) added after this window started:
  // reload and repaint.
  if (currentSettings.theme.startsWith(USER_THEME_PREFIX) && !(currentSettings.theme in THEMES)) {
    void loadUserThemes().then(() => {
      for (const apply of appliers) apply();
    });
  }
}

/** Commit: write config.toml and broadcast to other windows. */
export function commitConfig(): void {
  invoke("save_app_config", { config: currentSettings })
    // Saving also mirrors into the selected profile (`profiles::mirror`), so it is synced when logged in.
    // Without this, appearance changes would sync only on profile save, delete or select, and stay on this machine.
    .then(() => syncSoon())
    .catch(console.error);
}

/**
 * Before committing: broadcast to other windows without writing.
 *
 * A slider or color picker fires `input` dozens of times per drag, so writing config.toml on each would write
 * it for the whole drag.
 */
export function previewConfig(): void {
  invoke("preview_app_config", { config: currentSettings }).catch(console.error);
}

/** Once at startup: subscribe to changes made by other windows. */
export async function subscribeConfig(): Promise<void> {
  await listen<Settings>("config-changed", (e) => adopt(e.payload));
  await listen<Settings>("config-preview", (e) => adopt(e.payload));
}
