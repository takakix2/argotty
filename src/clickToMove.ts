// clickToMove.ts: moves the cursor in the line being typed to where it was clicked.
//
// xterm.js's `altClickMovesCursor` sends one arrow key per cell, but a shell moves one character per key,
// so it overshoots on wide characters. This counts characters instead (a click on the right half of a wide
// character goes to its start; empty cells are skipped).
//
// It works with Alt / Option + click, and with a plain click while the shell has marked the start of input
// with OSC 133 (`B`), like Ghostty's `cursor-click-to-move`. Drags, apps that grab the mouse, the
// alternate buffer and clicks outside the current input line do nothing.

import type { IBufferLine, Terminal } from "@xterm/xterm";

/** One cell. `width` 0 is the right half of a wide character. `empty` means nothing written (end of line). */
export interface Cell {
  width: number;
  empty: boolean;
}

/** A position within a logical line (a run of wrapped rows). */
export interface At {
  row: number;
  col: number;
}

/** Number of characters before the position. The right half of a wide character counts as its start. */
function charIndex(cells: Cell[], pos: number): number {
  let p = Math.max(0, Math.min(pos, cells.length));
  while (p > 0 && p < cells.length && cells[p].width === 0) p--;
  let n = 0;
  for (let i = 0; i < p; i++) if (cells[i].width > 0 && !cells[i].empty) n++;
  return n;
}

/** How many ← / → to send from `from` (the cursor) to `to` (the click); positive is right. */
export function arrowsBetween(rows: Cell[][], from: At, to: At): number {
  const cols = rows[0]?.length ?? 0;
  if (cols === 0) return 0;
  const cells = rows.flat();
  return charIndex(cells, to.row * cols + to.col) - charIndex(cells, from.row * cols + from.col);
}

/** The key sequence to send (`ESC O` in application cursor key mode). */
export function arrowKeys(n: number, applicationCursor: boolean): string {
  if (n === 0) return "";
  const key = applicationCursor ? (n > 0 ? "\x1bOC" : "\x1bOD") : n > 0 ? "\x1b[C" : "\x1b[D";
  return key.repeat(Math.abs(n));
}

function cellsOf(line: IBufferLine, cols: number): Cell[] {
  const out: Cell[] = [];
  for (let x = 0; x < cols; x++) {
    const c = line.getCell(x);
    out.push({ width: c?.getWidth() ?? 1, empty: !c || (c.getWidth() > 0 && c.getChars() === "") });
  }
  return out;
}

const DRAG_PX = 4;

/** Attach to a pane's terminal (after `open`, in `mountTerminalInLeaf` in `panes.ts`). Returns the remover. */
export function installClickToMove(terminal: Terminal): () => void {
  // Start of input (OSC 133;B). Forgotten on execute (C), finish (D) and the next prompt (A).
  let inputStart: { marker: ReturnType<Terminal["registerMarker"]>; col: number } | null = null;
  const forget = () => {
    inputStart?.marker.dispose();
    inputStart = null;
  };
  const osc = terminal.parser.registerOscHandler(133, (data) => {
    const kind = data[0];
    if (kind === "B") {
      forget();
      inputStart = { marker: terminal.registerMarker(0), col: terminal.buffer.active.cursorX };
    } else if (kind === "A" || kind === "C" || kind === "D") {
      forget();
    }
    return false; // only reads the mark (does not get in the way of other handlers)
  });

  let down: { x: number; y: number; alt: boolean; plain: boolean } | null = null;
  const onDown = (e: MouseEvent) => {
    down =
      e.button === 0
        ? { x: e.clientX, y: e.clientY, alt: e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey, plain: !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey }
        : null;
  };
  const onUp = (e: MouseEvent) => {
    const d = down;
    down = null;
    if (!d || e.button !== 0 || (!d.alt && !d.plain)) return;
    if (Math.abs(e.clientX - d.x) > DRAG_PX || Math.abs(e.clientY - d.y) > DRAG_PX) return;
    const x = e.clientX;
    const y = e.clientY;
    // Whether a selection remains (e.g. a double-click word selection) is checked after xterm.js has handled it.
    setTimeout(() => moveTo(x, y, d.alt), 0);
  };

  const moveTo = (clientX: number, clientY: number, alt: boolean): void => {
    if (terminal.hasSelection()) return;
    if (terminal.modes.mouseTrackingMode !== "none") return;
    const buf = terminal.buffer.active;
    if (buf.type !== "normal") return;
    if (!alt && !inputStart) return; // a plain click works only while the shell says it is taking input
    const screen = terminal.element?.querySelector(".xterm-screen");
    if (!screen) return;
    const r = screen.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const col = Math.min(terminal.cols - 1, Math.max(0, Math.floor(((clientX - r.left) / r.width) * terminal.cols)));
    const row = Math.floor(((clientY - r.top) / r.height) * terminal.rows);
    if (row < 0 || row >= terminal.rows) return;

    // The logical line holding the cursor (the wrapped rows).
    const cursorLine = buf.baseY + buf.cursorY;
    let first = cursorLine;
    while (first > 0 && buf.getLine(first)?.isWrapped) first--;
    let last = cursorLine;
    while (buf.getLine(last + 1)?.isWrapped) last++;
    const target = buf.viewportY + row;
    if (target < first || target > last) return;

    const rows: Cell[][] = [];
    for (let i = first; i <= last; i++) {
      const line = buf.getLine(i);
      if (!line) return;
      rows.push(cellsOf(line, terminal.cols));
    }
    const to = { row: target - first, col };
    if (!alt && inputStart) {
      // Clicks before the input start (on the prompt) do not move.
      const startLine = inputStart.marker.line;
      if (startLine < 0) return;
      const start = { row: startLine - first, col: inputStart.col };
      if (start.row < 0) return; // the start is on another logical line
      if (to.row < start.row || (to.row === start.row && to.col < start.col)) return;
    }
    const n = arrowsBetween(rows, { row: cursorLine - first, col: buf.cursorX }, to);
    const keys = arrowKeys(n, terminal.modes.applicationCursorKeysMode);
    if (keys) terminal.input(keys, true); // the same path as typing (onData → pty)
  };

  const el = terminal.element;
  el?.addEventListener("mousedown", onDown, true);
  el?.addEventListener("mouseup", onUp, true);
  return () => {
    el?.removeEventListener("mousedown", onDown, true);
    el?.removeEventListener("mouseup", onUp, true);
    osc.dispose();
    forget();
  };
}
