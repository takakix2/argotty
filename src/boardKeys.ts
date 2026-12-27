// boardKeys.ts: keys while the board has focus (the same fingers as lazygit / TUIs). KeyboardEvent to
// action. Pure.
//
// Only `#board`'s keydown listens (`boardGit.ts`). xterm takes keys only from its own textarea, so
// single keys on the board do not leak into the terminal, and this is silent while in the terminal.
// Modified keys (except Shift) are not read: the window's capture handles Alt+arrow pane moves, ⌘C copy
// and so on. The exception is Ctrl+D / Ctrl+U for scrolling the detail (as in vim / less).
// Nothing is read during IME composition (`isComposing` / keyCode 229).

export type BoardKey =
  | "down"
  | "up"
  | "first"
  | "last"
  | "open"
  | "back"
  | "escape"
  | "halfDown"
  | "halfUp"
  | "prevTab"
  | "nextTab"
  | "toggleTree"
  | "reload"
  | `tab${1 | 2 | 3 | 4}`;

export function matchBoardKey(e: KeyboardEvent): BoardKey | null {
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.altKey || e.metaKey) return null;
  if (e.ctrlKey) {
    if (e.shiftKey) return null;
    const k = e.key.toLowerCase();
    if (k === "d") return "halfDown";
    if (k === "u") return "halfUp";
    return null;
  }
  switch (e.key) {
    case "j": case "ArrowDown": return "down";
    case "k": case "ArrowUp": return "up";
    case "g": case "Home": return "first";
    case "G": case "End": return "last";
    case "Enter": case "l": case "ArrowRight": return "open";
    case "h": case "ArrowLeft": return "back";
    case "Escape": return "escape";
    case "PageDown": return "halfDown";
    case "PageUp": return "halfUp";
    case "[": return "prevTab";
    case "]": return "nextTab";
    // ` as in lazygit's Files panel; t too, because ` is Shift+@ on a JIS keyboard.
    case "`": case "t": return "toggleTree";
    case "r": case "R": return "reload";
    case "1": case "2": case "3": case "4": return `tab${Number(e.key) as 1 | 2 | 3 | 4}`;
  }
  return null;
}

/** Where you land from the current key among the selectable ones. Without a current key (gone, or none yet)
 *  the first (the last when going up). */
export function moveSelection(keys: readonly string[], current: string | null, to: "down" | "up" | "first" | "last"): string | null {
  if (keys.length === 0) return null;
  if (to === "first") return keys[0];
  if (to === "last") return keys[keys.length - 1];
  const i = current === null ? -1 : keys.indexOf(current);
  if (i < 0) return to === "down" ? keys[0] : keys[keys.length - 1];
  const j = to === "down" ? Math.min(keys.length - 1, i + 1) : Math.max(0, i - 1);
  return keys[j];
}
