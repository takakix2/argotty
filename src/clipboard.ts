import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ShellSession } from "./session";
import { showCopied } from "./copyOnSelect";

/** Copies the selection to the OS clipboard: xterm's, or what the program in the pane selected and copied
 *  itself (`osc52.ts`). Does nothing without either. */
export async function copySelection(session: ShellSession): Promise<void> {
  const text = session.terminal.getSelection() || session.programCopied;
  if (!text) {
    console.warn("[clipboard] no selection to copy");
    return;
  }

  try {
    await writeText(text);
    showCopied(text); // the "copied N characters" notice at the bottom right (same as copy on select, `copyOnSelect.ts`)
  } catch (error) {
    console.warn("[clipboard] write failed", error);
  }
}

/** Puts the OS clipboard into the terminal.
 *
 *  Go through `terminal.paste()`; do not send straight to `pty_write`. The bracketed paste markers
 *  (`ESC[200~ … ESC[201~`) are added by xterm.js's `paste()`, not by the writing side. Bypass it and
 *  a shell that asked for bracketed paste gets none, so a pasted newline arrives as Enter and lines run
 *  without Return being pressed. This is what protects against pasting accidents (a multi-line paste
 *  containing `sudo rm …`).
 *
 *  The output of `terminal.paste()` arrives in `onData`, and `terminalInput.ts` passes it to `pty_write`. */
export async function pasteToTerminal(session: ShellSession): Promise<void> {
  const text = await readText();
  if (!text) return;
  session.terminal.paste(text);
}
