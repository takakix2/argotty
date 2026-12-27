// Drops the "end" of a composition that never started (Linux desktop).
//
// With fcitx5 + Mozc on Wayland GNOME, pressing space after committing text typed that text again:
//
//   compositionstart … compositionend "aa"     ← the real end
//   keydown keyCode=229
//   input (full-width space)
//   compositionend (full-width space)          ← no compositionstart
//
// xterm.js 5.5.0 does not check that a composition started, and resends from the previous start position
// (upstream issues 6078, 6060, 6140). The space itself has already been sent, so nothing is lost by
// stopping this event in the capture phase on `.xterm-helpers`, before xterm's listener on the textarea.
//
// Composition events arrive at all only because the IME preedit that wry turns off is restored (`lib.rs`).

import type { Terminal } from "@xterm/xterm";

export type CompositionEdge = "compositionstart" | "compositionend";

/** Whether a composition is open (`compositionstart` seen, `compositionend` not yet). */
export interface CompositionGuardState {
  open: boolean;
}

/**
 * The next state, and whether to keep this event from xterm. Pure.
 * - `compositionstart` -> open (passed on)
 * - `compositionend` -> closed. Not passed on if nothing was open (a stray end)
 */
export function nextCompositionGuard(
  state: CompositionGuardState,
  edge: CompositionEdge,
): { next: CompositionGuardState; block: boolean } {
  if (edge === "compositionstart") return { next: { open: true }, block: false };
  return { next: { open: false }, block: !state.open };
}

/** Call once right after opening the terminal (`terminal.textarea` exists only after `open()`). */
export function installStrayCompositionEndGuard(terminal: Terminal): void {
  const ta = terminal.textarea;
  const helpers = ta?.parentElement;
  if (!ta || !helpers) return;

  let state: CompositionGuardState = { open: false };
  helpers.addEventListener(
    "compositionstart",
    (e) => {
      if (e.target === ta) state = nextCompositionGuard(state, "compositionstart").next;
    },
    true,
  );
  helpers.addEventListener(
    "compositionend",
    (e) => {
      if (e.target !== ta) return;
      const r = nextCompositionGuard(state, "compositionend");
      state = r.next;
      if (r.block) e.stopPropagation();
    },
    true,
  );
}
