import type { Terminal } from "@xterm/xterm";
import type { SerializeAddon } from "@xterm/addon-serialize";

const BUFFER_SAVE_DEBOUNCE_MS = 1000;

/** Where screen buffers are kept: `sessionStorage`, not `localStorage`.
 *
 * The reason is a lifetime mismatch. A saved screen is read only when `session.ts` has confirmed through
 * `pty_exists` that the native process is alive, so its useful life is shorter than the process's, while
 * `localStorage` outlives the process. `sessionStorage` matches exactly: on macOS WKWebView it survives a
 * reload and is gone on app restart. Nothing is left on disk, so terminal output never sits in persistent
 * storage.
 *
 * Do not go back to `localStorage`. `tests/frontend/terminalPersistence.test.ts` forbids writing to it. */
const store = (): Storage => sessionStorage;

/** Upper limit of scrollback lines saved.
 *
 * Saving the whole screen with `serialize()` fills the ~5MB-per-origin storage as tabs grow (the same
 * limit applies to `sessionStorage`). Restore only needs the recent screen after a WebView reload. */
const BUFFER_SAVE_SCROLLBACK = 500;

/** Save limit per tab (characters): the last wall if it is still large after limiting lines. */
const BUFFER_MAX_CHARS = 256 * 1024;

/** The quota warning is shown once per app launch. */
let quotaWarned = false;

/** Discards a tab's saved screen.
 *
 * Call it when a tab is closed, or `hsh-buffer-<id>` entries of closed tabs stay orphaned, pile up and
 * eat the quota (which feeds the silently-wrong case below). */
export function dropTerminalBuffer(sessionId: string): void {
  try {
    store().removeItem(`hsh-buffer-${sessionId}`);
  } catch (e) {
    console.warn("Failed to drop terminal buffer:", e);
  }
}

/** Reclaims screen buffers older versions left in `localStorage`.
 *
 * Switching storage alone does not help existing installs: `hsh-buffer-*` entries already on disk would
 * stay, nobody reads them, and nothing ever breaks.
 *
 * Safe to run on every start (finds nothing after the first). No "done once" flag: the flag itself would
 * be the next leftover, and if it vanished first the cleanup would stop. */
export function sweepLegacyPersistedBuffers(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith("hsh-buffer-")) localStorage.removeItem(key);
    }
  } catch (e) {
    console.warn("Failed to sweep legacy terminal buffers:", e);
  }
}

/** Returns true if the saved screen was redrawn (the old prompt is then at the end). */
export function restoreTerminalBuffer(sessionId: string, terminal: Terminal): boolean {
  try {
    const savedBuffer = store().getItem(`hsh-buffer-${sessionId}`);
    if (savedBuffer) {
      terminal.write(savedBuffer);
      return true;
    }
  } catch (e) {
    console.warn("Failed to restore terminal buffer:", e);
  }
  return false;
}

export function installTerminalBufferPersistence(
  sessionId: string,
  terminal: Terminal,
  serializeAddon: SerializeAddon,
  isDisposed: () => boolean,
): void {
  let saveTimeout: number | null = null;
  const scheduleSave = () => {
    if (saveTimeout) window.clearTimeout(saveTimeout);
    saveTimeout = window.setTimeout(() => {
      if (isDisposed()) return;
      try {
        const state = serializeAddon.serialize({ scrollback: BUFFER_SAVE_SCROLLBACK });
        if (state.length > BUFFER_MAX_CHARS) {
          // Do not save truncated: serialize output is ANSI, and cutting it mid-sequence garbles the restore.
          // Not saving (starting from an empty screen) is safer.
          dropTerminalBuffer(sessionId);
          return;
        }
        store().setItem(`hsh-buffer-${sessionId}`, state);
      } catch (e) {
        // On failure remove the old value. Keeping it, saving stops silently and the next restore
        // redraws an old screen: "not restored" is noticeable, "restored something old" is not.
        dropTerminalBuffer(sessionId);
        console.warn("Failed to save terminal buffer:", e);
        // Report once instead of swallowing. Terminal surface, so English (i18n rules).
        if (!quotaWarned) {
          quotaWarned = true;
          terminal.write("\r\n[berth] Screen restore is off: browser storage is full.\r\n");
        }
      }
    }, BUFFER_SAVE_DEBOUNCE_MS);
  };

  terminal.onRender(scheduleSave);
  terminal.onData(scheduleSave);
}
