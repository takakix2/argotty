// osc52.ts: lets a program in a pane copy to the clipboard (OSC 52).
//
// A full-screen program that takes the mouse (Claude Code, vim, tmux) makes its own selection: xterm.js has
// none, so neither copy on select nor the context menu has anything to copy. Such a program sends the text
// with OSC 52 instead. Over ssh it is the only way it can reach this computer's clipboard.
// Writing only; reading is refused (`osc52Rules.ts`).

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ShellSession } from "./session";
import { showCopied } from "./copyOnSelect";
import { clipboardTextFromOsc52 } from "./osc52Rules";

/** Attached when the terminal is created (`session.ts`). */
export function installOsc52(session: ShellSession): void {
  session.terminal.parser.registerOscHandler(52, (data) => {
    const text = clipboardTextFromOsc52(data);
    if (text === null) return true;
    session.programCopied = text;
    writeText(text)
      .then(() => showCopied(text))
      .catch((err) => console.warn("[osc52] write failed", err));
    return true;
  });
}

/** Forgets the program's copy once its selection is likely gone (a new left press, or typing), so the
 *  menu's Copy never brings back an old text. After `open` (`mountTerminalInLeaf` in `panes.ts`). */
export function installProgramCopyReset(session: ShellSession): () => void {
  const el = session.terminal.element;
  const onMouse = (e: MouseEvent) => {
    if (e.button === 0) session.programCopied = undefined;
  };
  const onKey = () => {
    session.programCopied = undefined;
  };
  el?.addEventListener("mousedown", onMouse, true);
  el?.addEventListener("keydown", onKey, true);
  return () => {
    el?.removeEventListener("mousedown", onMouse, true);
    el?.removeEventListener("keydown", onKey, true);
  };
}
