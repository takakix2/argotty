// keymap.ts: the key table. A pure module that only resolves a KeyboardEvent to an action.
// Two families: the tab / copy-paste / zoom keys common to GNOME Terminal, Terminal.app and Windows
// Terminal (run by shortcuts.ts), and pane actions (split/focus/resize/close-pane/rotate, run by
// panes.ts). Both can be rebound with `[keybind]`.

export type ShortcutAction =
  | "copy"
  | "paste"
  | "selectAll"
  | "newTab"
  | "closeTab"
  | "nextTab"
  | "prevTab"
  | "moveTabLeft"
  | "moveTabRight"
  | "zoomIn"
  | "zoomOut"
  | "zoomReset"
  | "openSettings"
  | "toggleBoard"
  | "toggleFooter"
  | "focusGit"
  | "find"
  | `goToTab${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;

/** The pressed digit 1–9 (falls back to the physical `Digit1`… key, since modifiers change the character on
 *  some layouts). */
function digitOf(e: KeyboardEvent): number | null {
  if (/^[1-9]$/.test(e.key)) return Number(e.key);
  const m = /^Digit([1-9])$/.exec(e.code ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Resolves a physical key event to a standard terminal action; null if none.
 *
 * Rules:
 * - macOS: `Cmd+letter`, except close-tab is `Cmd+Shift+W` (`Cmd+W` is close-pane in panes.ts).
 *   Tab switching is `Cmd+Shift+[ ]`, moving the tab `Cmd+Shift+←/→`.
 * - Linux/Windows: `Ctrl+Shift+letter` (plain `Ctrl+C` stays SIGINT). Tab switching
 *   `Ctrl+PgUp/PgDn` (with Shift it moves the tab; Ctrl+Shift+arrows stay with the programs), zoom `Ctrl + +/-/0`.
 * - `+` needs Shift on many layouts, so zoom ignores Shift.
 * - Settings is `Ctrl+,` on Linux/Windows, a deliberate exception to `Ctrl+Shift+letter`: the
 *   convention is fixed (Windows Terminal, VS Code), and unlike `Ctrl+C`, `Ctrl+,` produces no ASCII
 *   control code, so taking it breaks nothing in the terminal.
 */
export function matchShortcut(e: KeyboardEvent, mac: boolean): ShortcutAction | null {
  const k = e.key.toLowerCase();

  // Jump to a tab by number: macOS ⌘1–9, Linux / Windows Alt+1–9 (like GNOME Terminal and Ghostty;
  // pane actions also use Alt). 9 is the last tab, as in browsers. This takes over readline's Alt+digit.
  const digit = digitOf(e);
  if (digit !== null && !e.shiftKey && !e.ctrlKey) {
    if (mac ? e.metaKey && !e.altKey : e.altKey && !e.metaKey) return `goToTab${digit as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}`;
  }

  if (mac) {
    if (!e.metaKey || e.ctrlKey || e.altKey) return null;
    // Zoom ('+' needs Shift, so test it first, ignoring Shift)
    if (k === "=" || k === "+") return "zoomIn";
    if (k === "-" || k === "_") return "zoomOut";
    if (k === "0") return "zoomReset";
    if (!e.shiftKey) {
      switch (k) {
        case "c": return "copy";
        case "v": return "paste";
        case "a": return "selectAll";
        case "t": return "newTab";
        case ",": return "openSettings"; // Cmd+, as in Terminal.app / iTerm2 / Warp
        case "b": return "toggleBoard"; // board (Cmd+B, like VS Code's sidebar, `board.ts`)
        case "j": return "toggleFooter"; // footer (Cmd+J, like VS Code's bottom panel: B side, J bottom)
        case "f": return "find"; // find in the screen (`search.ts`)
      }
    } else {
      switch (k) {
        case "w": return "closeTab";
        case "g": return "focusGit"; // to / from the board's "changes"
        case "}": case "]": return "nextTab";
        case "{": case "[": return "prevTab";
        case "arrowleft": return "moveTabLeft";
        case "arrowright": return "moveTabRight";
      }
    }
    return null;
  }

  // Linux / Windows
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  // Zoom (ignores Shift)
  if (e.key === "=" || e.key === "+") return "zoomIn";
  if (e.key === "-" || e.key === "_") return "zoomOut";
  if (e.key === "0") return "zoomReset";
  // Tab switching and settings (no Shift)
  if (!e.shiftKey) {
    if (e.key === "PageDown") return "nextTab";
    if (e.key === "PageUp") return "prevTab";
    if (k === ",") return "openSettings"; // Ctrl+, as in Windows Terminal / VS Code (see the doc comment above)
    return null;
  }
  // Copy / paste family (Shift required)
  switch (k) {
    case "c": return "copy";
    case "v": return "paste";
    case "a": return "selectAll";
    case "t": return "newTab";
    case "w": return "closeTab";
    // Board. Not Alt+B, which is "back one word" in bash and others.
    case "b": return "toggleBoard";
    // Footer (B side, J bottom). Not Ctrl+J: the shell needs it as LF.
    case "j": return "toggleFooter";
    // To / from the board's "changes". Not Ctrl+G, which is "abort" in readline / emacs.
    case "g": return "focusGit";
    // Find in the screen. Not Ctrl+F, which is "forward one character" in readline.
    case "f": return "find";
    case "pageup": return "moveTabLeft";
    case "pagedown": return "moveTabRight";
  }
  return null;
}

// ─── Pane actions (run by `panes.ts`) ────────────────────────────────────────
// Default keys are tuned per OS (GNOME and others have no equivalent). Each arrow direction is a
// separate action, so each can be rebound.

export type PaneAction =
  | "splitRight"
  | "splitDown"
  | "closePane"
  | "zoomPane"
  | "rotatePanes"
  | `focusPane${"Left" | "Right" | "Up" | "Down"}`
  | `resizePane${"Left" | "Right" | "Up" | "Down"}`;

export type KeyAction = ShortcutAction | PaneAction;

const ARROW_NAME: Record<string, "Left" | "Right" | "Up" | "Down"> = {
  ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down",
};

/**
 * Default keys of the pane actions; null if none.
 * - macOS (Cmd): focus Cmd+Opt+arrows / resize Cmd+Ctrl+arrows / split right Cmd+D / split down
 *   Cmd+Shift+D / close Cmd+W (Cmd+Shift+W is closeTab) / zoom Cmd+Shift+Enter / rotate Cmd+Opt+O
 * - Linux / Windows (Alt): focus Alt+arrows / resize Alt+Shift+arrows / split right Alt+Shift+H /
 *   split down Alt+Shift+V / close Alt+K / zoom Alt+Z / rotate Alt+O
 */
export function matchPaneDefault(e: KeyboardEvent, mac: boolean): PaneAction | null {
  const arrow = ARROW_NAME[e.key];
  const k = e.key.toLowerCase();
  if (mac) {
    if (!e.metaKey) return null;
    if (e.altKey && arrow) return `focusPane${arrow}`;
    if (e.ctrlKey && arrow) return `resizePane${arrow}`;
    if (k === "d") return e.shiftKey ? "splitDown" : "splitRight";
    if (k === "w" && !e.shiftKey) return "closePane";
    if (e.shiftKey && (e.key === "Enter" || e.key === "Return")) return "zoomPane";
    if (e.altKey && k === "o") return "rotatePanes";
    return null;
  }
  if (!e.altKey) return null;
  if (e.shiftKey && arrow) return `resizePane${arrow}`;
  if (arrow) return `focusPane${arrow}`;
  if (e.shiftKey && k === "h") return "splitRight";
  if (e.shiftKey && k === "v") return "splitDown";
  if (k === "k") return "closePane";
  if (k === "z") return "zoomPane";
  if (k === "o") return "rotatePanes";
  return null;
}

/** Whether the action is a jump to a tab number (also narrows the type, so `shortcuts.ts`'s switch can cover
 *  the rest). */
export function isGoToTab(a: ShortcutAction): a is `goToTab${1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9}` {
  return a.startsWith("goToTab");
}

// ─── Key binding overrides (`[keybind]` in config.toml) ───────────────────────
//
//   [keybind]
//   find = "ctrl+shift+f"     # action = key (modifiers and key name joined with +)
//   toggleBoard = ""          # "" removes the key
//
// An overridden action responds only to the new key (the old one is released); other actions keep
// their defaults. Modifiers: ctrl / shift / alt (option) / cmd (command, meta, super). Keys: one
// character, a digit, pageup / pagedown / enter / tab / escape / space / comma / plus / minus / f1–f12.
// Pane actions (splitRight / focusPaneLeft / …, `PaneAction`) are rebound in the same table.
// An override beats every action: placed on another action's default key, that default does not fire.
// Unknown action names and unreadable keys are ignored with a console warning (the default stays).

export const SHORTCUT_ACTIONS: readonly ShortcutAction[] = [
  "copy", "paste", "selectAll", "newTab", "closeTab", "nextTab", "prevTab", "moveTabLeft", "moveTabRight",
  "zoomIn", "zoomOut", "zoomReset", "openSettings", "toggleBoard", "toggleFooter", "focusGit", "find",
  "goToTab1", "goToTab2", "goToTab3", "goToTab4", "goToTab5", "goToTab6", "goToTab7", "goToTab8", "goToTab9",
];

export const PANE_ACTIONS: readonly PaneAction[] = [
  "splitRight", "splitDown", "closePane", "zoomPane", "rotatePanes",
  "focusPaneLeft", "focusPaneRight", "focusPaneUp", "focusPaneDown",
  "resizePaneLeft", "resizePaneRight", "resizePaneUp", "resizePaneDown",
];

export const ALL_ACTIONS: readonly KeyAction[] = [...SHORTCUT_ACTIONS, ...PANE_ACTIONS];

function isPaneAction(a: KeyAction): a is PaneAction {
  return (PANE_ACTIONS as readonly string[]).includes(a);
}

export interface Combo {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
}

const KEY_NAMES: Record<string, string> = {
  comma: ",", plus: "+", minus: "-", space: " ", esc: "escape", return: "enter",
  left: "arrowleft", right: "arrowright", up: "arrowup", down: "arrowdown",
};
const MODS: Record<string, keyof Omit<Combo, "key">> = {
  ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt", opt: "alt",
  cmd: "meta", command: "meta", meta: "meta", super: "meta",
};

/** Parses `"ctrl+shift+f"`; null if unreadable. */
export function parseCombo(text: string): Combo | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  // When the last key is "+" ("ctrl++"), take it out before splitting.
  const plusKey = s.endsWith("++") || s === "+";
  const parts = (plusKey ? s.slice(0, -1) : s).split("+").filter((p) => p !== "");
  const combo: Combo = { ctrl: false, shift: false, alt: false, meta: false, key: plusKey ? "+" : "" };
  for (const p of parts) {
    const mod = MODS[p];
    if (mod) {
      combo[mod] = true;
      continue;
    }
    if (combo.key) return null; // two keys
    const name = KEY_NAMES[p] ?? p;
    if (name.length !== 1 && !/^(f([1-9]|1[0-2])|pageup|pagedown|enter|tab|escape|backspace|delete|home|end|arrow(up|down|left|right))$/.test(name)) return null;
    combo.key = name;
  }
  return combo.key ? combo : null;
}

/** Whether the pressed key is that combination. Modifiers must match exactly; digits and letters are also
 *  matched by physical key (layouts change the character). */
export function comboMatches(c: Combo, e: KeyboardEvent): boolean {
  if (e.ctrlKey !== c.ctrl || e.shiftKey !== c.shift || e.altKey !== c.alt || e.metaKey !== c.meta) return false;
  const key = e.key.toLowerCase();
  if (key === c.key) return true;
  const code = e.code ?? "";
  if (/^[0-9]$/.test(c.key)) return code === `Digit${c.key}`;
  if (/^[a-z]$/.test(c.key)) return code === `Key${c.key.toUpperCase()}`;
  return false;
}

/** The spelling shown in the Help list (`Ctrl+Shift+F` / `Cmd+Shift+G`).
 *  Modifier order matches the hand-written Help rows: Cmd first, Shift last. */
export function formatCombo(c: Combo): string {
  const mods = [c.meta && "Cmd", c.ctrl && "Ctrl", c.alt && "Alt", c.shift && "Shift"].filter(Boolean);
  const arrows: Record<string, string> = { arrowleft: "←", arrowright: "→", arrowup: "↑", arrowdown: "↓" };
  const key = arrows[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0].toUpperCase() + c.key.slice(1));
  return [...mods, key].join("+");
}

/** Reads `[keybind]`: action → combination (null = unbound). Unknown actions and unreadable keys are dropped
 *  with a warning. */
export function readKeybind(raw: Record<string, unknown> | undefined): Map<KeyAction, Combo | null> {
  const out = new Map<KeyAction, Combo | null>();
  for (const [action, value] of Object.entries(raw ?? {})) {
    if (!(ALL_ACTIONS as readonly string[]).includes(action)) {
      console.warn(`[keybind] unknown action "${action}" — ignored`);
      continue;
    }
    if (typeof value !== "string") continue;
    if (value.trim() === "") {
      out.set(action as KeyAction, null);
      continue;
    }
    const c = parseCombo(value);
    if (c) out.set(action as KeyAction, c);
    else console.warn(`[keybind] ${action} = "${value}" could not be read — the default stays`);
  }
  return out;
}

/** The overridden action for this key, of either family. */
function overrideFor(e: KeyboardEvent, overrides: Map<KeyAction, Combo | null>): KeyAction | null {
  for (const [action, combo] of overrides) if (combo && comboMatches(combo, e)) return action;
  return null;
}

/** Overrides first, then the default. An overridden action's original key no longer works.
 *  Null if the override key belongs to a pane action (the pane side picks it up). */
export function resolveShortcut(
  e: KeyboardEvent, mac: boolean, overrides: Map<KeyAction, Combo | null>,
): ShortcutAction | null {
  const o = overrideFor(e, overrides);
  if (o) return isPaneAction(o) ? null : o;
  const d = matchShortcut(e, mac);
  return d && !overrides.has(d) ? d : null;
}

/** The pane side (`panes.ts`): overrides first, then the default. Null if the override key belongs to a
 *  non-pane action. */
export function resolvePaneShortcut(
  e: KeyboardEvent, mac: boolean, overrides: Map<KeyAction, Combo | null>,
): PaneAction | null {
  const o = overrideFor(e, overrides);
  if (o) return isPaneAction(o) ? o : null;
  const d = matchPaneDefault(e, mac);
  return d && !overrides.has(d) ? d : null;
}
