// keybind.ts: caches the parsed `[keybind]` of config.toml (`readKeybind` in `keymap.ts`).
// Re-read when the settings change (`currentSettings.keybind` becomes a different object).

import { currentSettings } from "./themes";
import { readKeybind, type Combo, type KeyAction } from "./keymap";

let source: unknown = undefined;
let cached = new Map<KeyAction, Combo | null>();

/** Current overrides (action -> key combination; null removes the binding). */
export function keybindOverrides(): Map<KeyAction, Combo | null> {
  const raw = currentSettings.keybind;
  if (raw !== source) {
    source = raw;
    cached = readKeybind(raw as Record<string, unknown> | undefined);
  }
  return cached;
}
