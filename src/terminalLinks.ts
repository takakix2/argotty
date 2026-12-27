// terminalLinks.ts: opens URLs shown in the terminal (login URLs and pull request links printed by CLI tools).
//
// Two sources:
//    - plain `https://…`, picked up by `@xterm/addon-web-links`;
//    - links set by programs (OSC 8: `ls --hyperlink`, `cargo`, Claude Code), through xterm's own `linkHandler`.
// Only Ctrl + click (⌘ + click on macOS) opens: a plain click is for selecting and for moving the cursor in
// the line being edited (`clickToMove.ts`), as in VS Code, Windows Terminal and iTerm.
// Hovering shows the real destination near the mouse with a "Ctrl+click to open" hint (nothing for non-web
// targets): in OSC 8 the visible text can differ from the target (`[official site](https://fake)`).
// Opening goes through the one Rust command `open_link` (shared with the board), which lets only `http(s)`
// out (`file:` and `javascript:` are refused).

import type { Terminal } from "@xterm/xterm";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { invoke } from "@tauri-apps/api/core";
import { i18n } from "./i18n";
import { isMac } from "./platform";
import { isWebUrl, wantsOpen } from "./linkRules";

let hint: HTMLElement | null = null;

function showHint(e: MouseEvent, url: string): void {
  // Non-web targets (file: and the like) are not opened, so nothing is shown.
  if (!isWebUrl(url)) {
    hideHint();
    return;
  }
  if (!hint) {
    hint = document.createElement("div");
    hint.id = "link-hint";
    hint.setAttribute("role", "tooltip");
    document.body.appendChild(hint);
  }
  const key = isMac() ? "⌘" : "Ctrl";
  hint.textContent = `${url}  —  ${i18n.t("link.open_hint", { key })}`;
  hint.classList.add("show");
  // Below and right of the mouse, pulled inward if it would leave the window.
  const pad = 8;
  const r = hint.getBoundingClientRect();
  const x = Math.min(e.clientX + 14, window.innerWidth - r.width - pad);
  const y = e.clientY + 18 + r.height > window.innerHeight ? e.clientY - r.height - 10 : e.clientY + 18;
  hint.style.left = `${Math.max(pad, x)}px`;
  hint.style.top = `${Math.max(pad, y)}px`;
}

function hideHint(): void {
  hint?.classList.remove("show");
}

function open(e: MouseEvent, url: string): void {
  if (!wantsOpen(e, isMac()) || !isWebUrl(url)) return;
  hideHint();
  void invoke("open_link", { url }).catch((err) => console.warn("[links] open_link failed", err));
}

/** Attached when a terminal is created (`terminalSetup.ts`). */
export function attachLinks(terminal: Terminal): void {
  try {
    terminal.loadAddon(
      new WebLinksAddon(open, {
        hover: (e, text) => showHint(e, text),
        leave: () => hideHint(),
      }),
    );
  } catch (e) {
    console.warn("[links] web-links addon failed to load", e);
  }
  // OSC 8 (links set by programs). `text` is the target URI.
  terminal.options.linkHandler = {
    activate: (e, uri) => open(e, uri),
    hover: (e, uri) => showHint(e, uri),
    leave: () => hideHint(),
    allowNonHttpProtocols: false,
  };
}
