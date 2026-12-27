// attention.ts: bell and "done" notifications.
//
// On a bell (BEL) or a notification sent by a program (OSC 9 / 777;notify / 99), a pane that is not
// being looked at gets a small mark on its tab (cleared when the pane is opened). If the window is
// not in front, the taskbar / Dock flashes (`requestUserAttention`). No sound.
// There are no OS popup notifications: that would need Tauri's notification plugin.
// Some programs (Claude Code among them) notify only terminals they recognize; your own lines work:
// `printf '\a'` or `make; printf '\e]777;notify;make;done\a'`.

import type { Terminal } from "@xterm/xterm";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { activeSessionId } from "./session";
import { notificationText } from "./notifyRules";
import { emitPluginEvent } from "./pluginEvents";

const flagged = new Map<string, string>(); // sessionId → last notification text ("" for a bell)
let onChange: () => void = () => {};

/** Where to redraw when marks change (`updateTabLabels` in `tabs.ts`); injected to avoid a circular import. */
export function onAttentionChange(fn: () => void): void {
  onChange = fn;
}

/** Whether the pane has a mark (the last notification text; empty string for a bell). */
export function attentionOf(sessionId: string): string | undefined {
  return flagged.get(sessionId);
}

function raise(sessionId: string, text: string): void {
  const looking = document.hasFocus() && sessionId === activeSessionId;
  if (looking) return; // nothing for the pane being looked at
  flagged.set(sessionId, text);
  onChange();
  if (!document.hasFocus()) {
    void getCurrentWindow()
      .requestUserAttention(UserAttentionType.Informational)
      .catch((e) => console.warn("[attention] requestUserAttention failed", e));
  }
}

/** Cleared when the pane is looked at (`focusLeaf` in `panes.ts`, or the window coming back to front). */
export function clearAttention(sessionId: string): void {
  if (flagged.delete(sessionId)) onChange();
}

/** Attached when the terminal is created (`session.ts`). */
export function installAttention(terminal: Terminal, sessionId: string): void {
  terminal.onBell(() => {
    emitPluginEvent("bell", { pane: sessionId }); // reported even for the pane in view (separate from marking it)
    raise(sessionId, "");
  });
  for (const ident of [9, 777, 99] as const) {
    terminal.parser.registerOscHandler(ident, (data) => {
      const text = notificationText(ident, data);
      if (text === null) return false; // not a notification (9;4 / 9;9 go to other handlers)
      emitPluginEvent("notify", { pane: sessionId, text });
      raise(sessionId, text);
      return true;
    });
  }
}

/** When the window returns to front, clears the mark of the pane in view. Once at startup. */
export function installAttentionFocus(): void {
  window.addEventListener("focus", () => clearAttention(activeSessionId));
}
