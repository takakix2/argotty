// boardCopy.ts: the [Copy] button on the board's code blocks (added after `board.ts` renders).
//
// A command an agent asks you to run scrolls away in the pane's output. Put in a board section as ```sh it
// stays beside you and one press copies it (no selecting, no broken lines or stray spaces).
//
// The trailing newline is not copied, so pasting does not run it (the person presses Enter). Shells
// that use bracketed paste would not run it anyway, but not all do.

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { i18n } from "./i18n";

/** The text to copy from a code block (drops trailing newlines; inner newlines and spaces stay). */
export function copyTextOf(code: string): string {
  return code.replace(/(\r?\n)+$/, "");
}

const COPIED_MS = 1500;

/** Adds [Copy] to each `<pre>` in `content`, beside the code (`pre.board-code` in the CSS). */
export function addCopyButtons(content: HTMLElement): void {
  for (const pre of content.querySelectorAll("pre")) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "board-copy";
    btn.textContent = i18n.t("board.copy");
    pre.appendChild(btn);
    // A diagram hides its code and is wide itself: there the button stays in the corner.
    if (!pre.classList.contains("board-mermaid")) pre.classList.add("board-code");
  }
}

/** If the click was on [Copy], copies and returns true (called from the delegation in `board.ts`). */
export function handleCopyClick(target: EventTarget | null): boolean {
  const btn = (target as HTMLElement | null)?.closest<HTMLButtonElement>(".board-copy");
  if (!btn) return false;
  const code = btn.closest("pre")?.querySelector("code")?.textContent ?? "";
  void writeText(copyTextOf(code))
    .then(() => {
      btn.textContent = i18n.t("board.copied");
      window.setTimeout(() => {
        btn.textContent = i18n.t("board.copy");
      }, COPIED_MS);
    })
    .catch((e: unknown) => console.warn("[board] copy failed", e));
  return true;
}
