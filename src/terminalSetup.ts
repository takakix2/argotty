import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SerializeAddon } from "@xterm/addon-serialize";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { ImageAddon } from "@xterm/addon-image";
import { getTermOptions } from "./themes";
import { installWheelPerLine } from "./wheelPerLine";
import { attachSearch } from "./search";
import { attachLinks } from "./terminalLinks";

export interface TerminalBundle {
  terminal: Terminal;
  fitAddon: FitAddon;
  serializeAddon: SerializeAddon;
  /** Inline images (Sixel / iTerm2 IIP). undefined in a pane where the addon failed (text is unaffected). */
  imageAddon?: ImageAddon;
}

export function createTerminalBundle(): TerminalBundle {
  const terminal = new Terminal(getTermOptions());
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);

  // Fix CJK / full-width and emoji widths: xterm defaults to Unicode v6 tables, which miss East Asian Width
  // entries and break wrapping and cursor position. Guarded so an addon / xterm internal API mismatch does
  // not take down the whole terminal initialization.
  try {
    const unicode11Addon = new Unicode11Addon();
    terminal.loadAddon(unicode11Addon);
    terminal.unicode.activeVersion = "11";
  } catch (e) {
    console.warn("[unicode11] addon failed to activate; falling back to default width table", e);
  }

  const serializeAddon = new SerializeAddon();
  terminal.loadAddon(serializeAddon);

  // Inline images: accepts Sixel and iTerm2 IIP. Programs that draw pictures (ratatui-image's Picker etc.)
  // query the terminal, so advertising support is enough. The addon answers DA1 itself (`?62;4;9;22c`,
  // 4 = sixel; `_da1` in ImageAddon.ts), so loading is the whole wiring. A failure must not take down
  // initialization (same shape as unicode11).
  let imageAddon: ImageAddon | undefined;
  try {
    imageAddon = new ImageAddon();
    terminal.loadAddon(imageAddon);
  } catch (e) {
    imageAddon = undefined;
    console.warn("[image] addon failed to activate; images fall back to text", e);
  }

  // Split wheel events to apps that take the mouse into one report per line (`wheelPerLine.ts`).
  installWheelPerLine(terminal);

  // Search within the screen (`search.ts`).
  attachSearch(terminal);
  // Ctrl / Cmd + click opens URLs on the terminal (`terminalLinks.ts`).
  attachLinks(terminal);

  return { terminal, fitAddon, serializeAddon, imageAddon };
}

/** Loads the WebGL addon safely. On failure falls back to canvas (returns null).
 *  Keep the returned instance in the session and dispose it explicitly before terminal.dispose().
 *  `onLost`: called when the addon disposed itself after a context loss (the caller drops its reference to
 *  avoid a double dispose). */
export function loadWebGLAddon(terminal: Terminal, onLost?: () => void): WebglAddon | null {
  try {
    const webglAddon = new WebglAddon();

    // WebglAddon.dispose() throws if called after the GL context is gone (`this._terminal._core._store`
    // undefined). If that happens before loadAddon, xterm's AddonManager never reaches `isDisposed=true`
    // because of the throw, so the double-dispose guard fails and terminal.dispose() throws again. Wrap the
    // original dispose in try/catch so it never throws: safe and idempotent from every path (manual,
    // onContextLoss, terminal.dispose chain).
    const rawDispose = webglAddon.dispose.bind(webglAddon);
    webglAddon.dispose = () => {
      try {
        rawDispose();
      } catch {
        // The GL context is already gone. Nothing to clean up, but do not let the throw propagate.
      }
    };

    webglAddon.onContextLoss(() => {
      webglAddon.dispose();
      onLost?.();
    });
    terminal.loadAddon(webglAddon);
    return webglAddon;
  } catch (e) {
    console.warn("WebGL addon could not be loaded, using canvas fallback.", e);
    return null;
  }
}
