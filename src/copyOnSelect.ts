// copyOnSelect.ts: copy to the clipboard when a selection is finished, showing "Copied N characters".
//
// Copying happens when a mouse selection ends (drag, double-click word, triple-click line), not on
// every `onSelectionChange` while selecting (that would rewrite the clipboard dozens of times).
// The notice (`showCopied`) also appears for explicit copies (Ctrl+Shift+C, menu, `clipboard.ts`),
// so both look the same.
// It counts visible characters (`Intl.Segmenter`): a kana or a composed emoji counts as one.
// The notice is DOM (like settings and menus), so it is translated (`i18n.ts`).

import type { Terminal } from "@xterm/xterm";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { currentSettings } from "./themes";
import { i18n } from "./i18n";
import { countCharacters } from "./charCount";

const SHOW_MS = 1600;
let hideTimer: number | undefined;

/** Shows the "copied N characters" notice at the bottom right for a moment (replaced by the next copy). */
export function showCopied(text: string): void {
  let el = document.getElementById("copy-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "copy-toast";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    (document.getElementById("workspace") ?? document.body).appendChild(el);
  }
  const n = countCharacters(text);
  el.textContent = i18n.t(n === 1 ? "toast.copied_one" : "toast.copied", { n: String(n) });
  el.classList.add("show");
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => el?.classList.remove("show"), SHOW_MS);
}

/** Attaches to a pane's terminal (`mountTerminalInLeaf` in `panes.ts`, after `open`). Returns the detach
 *  function. */
export function installCopyOnSelect(terminal: Terminal): () => void {
  const el = terminal.element;
  const onUp = (e: MouseEvent) => {
    if (e.button !== 0 || !currentSettings.copyOnSelect) return;
    // The selection is settled after xterm.js has handled mouseup.
    setTimeout(() => {
      if (!terminal.hasSelection()) return;
      const text = terminal.getSelection();
      if (!text) return;
      writeText(text)
        .then(() => showCopied(text))
        .catch((err) => console.warn("[copyOnSelect] write failed", err));
    }, 0);
  };
  el?.addEventListener("mouseup", onUp);
  return () => el?.removeEventListener("mouseup", onUp);
}
