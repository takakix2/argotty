// settingsEntry.ts: the single entry point of the "open settings" action (gear button, Cmd+, / Ctrl+,).
//
// A separate module to avoid an import cycle (settingsWindow.ts is imported by settings.ts, so
// settings.ts cannot import from it).

import { openSettingsWindow } from "./settingsWindow";

/** Opens settings. An existing settings window is brought forward (the terminal stays visible while changing
 *  settings). `cat` shows that page (e.g. `"account"`). */
export function openSettings(cat?: string): void {
  openSettingsWindow(cat).catch(console.error);
}
