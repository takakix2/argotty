// search.ts: search within the screen (Ctrl+Shift+F / Cmd+F).
//
// Each pane has xterm.js's `@xterm/addon-search`; a short box appears at the top right of the
// terminal. It searches the current pane (including scrollback), case-insensitively.
//
// The same key toggles the box, Enter goes to the next match, Shift+Enter to the previous, Esc also
// closes (clearing highlights and returning to the terminal). Every keystroke searches again.
// The hit count is shown as "3/12" (`onDidChangeResults`).
// Highlight decorations accept only `#RRGGBB` (the addon's rule).
// Keys are in `keymap.ts` (`find`). Ctrl+F is left to the shell (readline's forward-char).

import type { IDisposable, Terminal } from "@xterm/xterm";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { i18n } from "./i18n";
import { resolveShortcut } from "./keymap";
import { keybindOverrides } from "./keybind";
import { isMac } from "./platform";
import { findAcross, type Hit, type Row } from "./searchAcross";

const addons = new WeakMap<Terminal, SearchAddon>();

/** Loaded when a terminal is created (`terminalSetup.ts`). */
export function attachSearch(terminal: Terminal): void {
  try {
    const addon = new SearchAddon();
    terminal.loadAddon(addon);
    addons.set(terminal, addon);
    addon.onDidChangeResults(({ resultIndex, resultCount }) => {
      // While the fallback (search across wrapped seams) is showing hits, the addon's "0" must not overwrite
      // the count.
      if (current === terminal && !(resultCount === 0 && across?.hits.length)) showCount(resultIndex, resultCount);
    });
  } catch (e) {
    console.warn("[search] addon failed to load; search is off for this pane", e);
  }
}

let current: Terminal | null = null;
let box: HTMLElement | null = null;
let input: HTMLInputElement | null = null;
let count: HTMLElement | null = null;

function options(incremental: boolean): ISearchOptions {
  return {
    caseSensitive: false,
    incremental,
    decorations: {
      matchBackground: "#7C6A0A",
      matchOverviewRuler: "#C9A227",
      activeMatchBackground: "#D97706",
      activeMatchColorOverviewRuler: "#F59E0B",
    },
  };
}

function showCount(index: number, total: number): void {
  if (!count) return;
  // Show "0/0" even with no query or no match: a blank left a gap between the box and the arrows.
  // There is no "not found" text, to keep the box short.
  if (!input?.value || total === 0) count.textContent = "0/0";
  else count.textContent = `${index >= 0 ? index + 1 : "?"}/${total}${total >= 1000 ? "+" : ""}`;
}

function find(dir: "next" | "previous", incremental = false): void {
  const addon = current ? addons.get(current) : undefined;
  const term = input?.value ?? "";
  if (!addon) return;
  if (!term) {
    addon.clearDecorations();
    clearAcross();
    showCount(-1, 0);
    return;
  }
  const pattern = searchPattern(term);
  const found =
    dir === "next"
      ? addon.findNext(pattern, { ...options(incremental), regex: true })
      : addon.findPrevious(pattern, { ...options(false), regex: true });
  if (found) {
    clearAcross();
    return;
  }
  findAcrossLines(term, dir, incremental);
}

/** Fallback when the addon finds nothing (`searchAcross.ts`): searches across the line breaks a TUI inserts
 *  itself, showing hits by selection. */
let across: { term: string; hits: Hit[]; index: number; marks: IDisposable[] } | null = null;

/** Paints all fallback hits in the addon's colors (the current one is shown by selection). A multi-line hit
 *  is painted line by line, only where there are characters. */
function paintAcross(terminal: Terminal, a: NonNullable<typeof across>): void {
  const buf = terminal.buffer.active;
  const cursorLine = buf.baseY + buf.cursorY;
  const deco = options(false).decorations;
  for (const h of a.hits) {
    for (const [i, s] of h.spans.entries()) {
      const marker = terminal.registerMarker(s.row - cursorLine);
      if (!marker) continue;
      a.marks.push(marker);
      const d = terminal.registerDecoration({
        marker,
        x: s.from,
        width: s.to - s.from,
        backgroundColor: deco?.matchBackground,
        overviewRulerOptions: i === 0 && deco?.matchOverviewRuler ? { color: deco.matchOverviewRuler } : undefined,
      });
      if (d) a.marks.push(d);
    }
  }
}

/** Removes the fallback's paint and selection. */
function clearAcross(): void {
  if (!across) return;
  for (const m of across.marks) m.dispose();
  current?.clearSelection();
  across = null;
}

function findAcrossLines(term: string, dir: "next" | "previous", incremental: boolean): void {
  const terminal = current;
  if (!terminal) return;
  if (!across || across.term !== term || incremental) {
    clearAcross();
    across = { term, hits: findAcross(rowsOf(terminal), term), index: -1, marks: [] };
    paintAcross(terminal, across);
  }
  const { hits } = across;
  if (hits.length === 0) {
    terminal.clearSelection();
    showCount(-1, 0);
    return;
  }
  const n = hits.length;
  across.index = across.index < 0 ? (dir === "next" ? 0 : n - 1) : (across.index + (dir === "next" ? 1 : n - 1)) % n;
  const h = hits[across.index];
  terminal.select(h.col, h.row, (h.endRow - h.row) * terminal.cols + h.endCol - h.col);
  terminal.scrollToLine(Math.max(0, h.row - Math.floor(terminal.rows / 2)));
  showCount(across.index, n);
}

/** The terminal's lines (including scrollback) as characters, columns and widths. */
function rowsOf(terminal: Terminal): Row[] {
  const buf = terminal.buffer.active;
  const rows: Row[] = [];
  const cell = buf.getNullCell();
  for (let y = 0; y < buf.length; y++) {
    const line = buf.getLine(y);
    const r: Row = { chars: [], cols: [], widths: [], wrapped: line?.isWrapped ?? false };
    if (line) {
      for (let x = 0; x < line.length; x++) {
        line.getCell(x, cell);
        const w = cell.getWidth();
        if (w === 0) continue; // right half of a wide character
        r.chars.push(cell.getChars() || " ");
        r.cols.push(x);
        r.widths.push(w);
      }
    }
    rows.push(r);
  }
  return rows;
}

/**
 * Turns typed (or selected) text into a regex that matches what is on screen.
 *
 * When a terminal cell holds a non-breaking space (U+00A0), xterm.js turns it into a plain space
 * when reading the selection but searches against the NBSP, so identical-looking text does not
 * match. A space therefore matches either. Every other character is literal (`.` and `(` are not
 * regex syntax).
 */
export function searchPattern(term: string): string {
  return [...term].map((c) => (c === " " || c === "\u00a0" ? "[ \\u00a0]" : c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))).join("");
}

function button(label: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "search-btn";
  b.textContent = label;
  b.title = title;
  b.setAttribute("aria-label", title);
  b.addEventListener("mousedown", (e) => e.preventDefault()); // do not steal focus from the input
  b.addEventListener("click", onClick);
  return b;
}

function build(): HTMLElement {
  const el = document.createElement("div");
  el.id = "search-box";
  el.setAttribute("role", "search");
  input = document.createElement("input");
  input.type = "text";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.placeholder = i18n.t("search.placeholder");
  input.addEventListener("input", () => find("next", true));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      find(e.shiftKey ? "previous" : "next");
    } else if (e.key === "Escape" || resolveShortcut(e, isMac(), keybindOverrides()) === "find") {
      // The same key (Ctrl+Shift+F / Cmd+F) closes it too, so it can be toggled from the keyboard alone.
      e.preventDefault();
      closeSearch();
    }
    e.stopPropagation(); // keep Esc / Enter / characters away from the terminal and shortcuts
  });
  count = document.createElement("span");
  count.className = "search-count";
  count.textContent = "0/0";
  // Magnifying glass before the input, from the bundled Nerd Font (`nf-fa-search`, U+F002).
  const icon = document.createElement("span");
  icon.className = "search-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = "";
  const field = document.createElement("span");
  field.className = "search-field";
  field.append(icon, input);
  // Clicking the icon focuses the input too (anywhere inside the frame lets you type).
  field.addEventListener("mousedown", (e) => {
    if (e.target !== input) {
      e.preventDefault();
      input?.focus();
    }
  });
  // The count sits at the right end inside the field. The arrows are grouped right after the field:
  // spaced apart they looked as weighty as the close button.
  field.append(count);
  const nav = document.createElement("span");
  nav.className = "search-nav";
  nav.append(
    button("↑", i18n.t("search.previous"), () => find("previous")),
    button("↓", i18n.t("search.next"), () => find("next")),
  );
  const close = button("×", i18n.t("search.close"), () => closeSearch());
  close.classList.add("search-close");
  el.append(field, nav, close);
  return el;
}

/** Toggle (Ctrl+Shift+F / Cmd+F). Closes if open; on opening, searches for the selected text. */
export function toggleSearch(terminal: Terminal): void {
  if (box?.classList.contains("open")) closeSearch();
  else openSearch(terminal);
}

/** Opens (searching for the selection if it is a single line). Searches the current pane. */
export function openSearch(terminal: Terminal): void {
  if (current && current !== terminal) {
    addons.get(current)?.clearDecorations();
    clearAcross(); // the previous pane's fallback paint, before `current` changes
  }
  current = terminal;
  box ??= build();
  // Attach to the top right of the searched pane (attached to the window, with the board open it
  // overlapped the board's tab row and looked like part of the board). `.pane-body` is
  // position: relative. Moving panes moves the box.
  (terminal.element?.parentElement ?? document.getElementById("workspace") ?? document.body).appendChild(box);
  // Use the pane terminal's font size and family. Read from the terminal, not the settings,
  // because sizes can differ per pane.
  box.style.fontSize = `${terminal.options.fontSize ?? 14}px`;
  if (terminal.options.fontFamily) box.style.fontFamily = terminal.options.fontFamily;
  box.classList.add("open");
  const selected = terminal.getSelection();
  if (input && selected && !selected.includes("\n")) input.value = selected;
  input?.focus();
  input?.select();
  find("next", true);
}

/** Closes: clears highlights and returns to the terminal. */
export function closeSearch(): void {
  if (current) addons.get(current)?.clearDecorations();
  clearAcross();
  box?.classList.remove("open");
  current?.focus();
}
