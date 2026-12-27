// How many ← / → to send to move the cursor to a clicked position (`clickToMove.ts`).
//
// xterm.js's Alt+click sends the difference in cells, which overshoots across wide characters (one
// character, two cells). A shell's ← / → move one character at a time.

import { describe, expect, test } from "bun:test";
import { arrowKeys, arrowsBetween, type Cell } from "../../src/clickToMove";

/** A string as one row of cells (wide characters take two cells, the right half has width 0). Padded with blanks to `cols`. */
function row(text: string, cols: number): Cell[] {
  const out: Cell[] = [];
  for (const ch of text) {
    const wide = /[　-鿿＀-￯]/.test(ch);
    out.push({ width: wide ? 2 : 1, empty: false });
    if (wide) out.push({ width: 0, empty: false });
  }
  while (out.length < cols) out.push({ width: 1, empty: true });
  return out;
}

describe("arrowsBetween — one row", () => {
  // "$ echo <w1><w2><w3> abc" (w = wide). Columns: $=0 ' '=1 e=2 c=3 h=4 o=5 ' '=6 w1=7,8 w2=9,10 w3=11,12 '
  // '=13 a=14 b=15 c=16
  const line = [row("$ echo あいう abc", 30)];
  const cursorAtEnd = { row: 0, col: 17 };

  test("ASCII only moves by cells and chars alike", () => {
    expect(arrowsBetween(line, cursorAtEnd, { row: 0, col: 15 })).toBe(-2); // before b
  });
  test("across wide characters, one arrow per character, not per cell", () => {
    // To before w2 (column 9): back over w2 w3 ' ' a b c, 6 characters (8 cells)
    expect(arrowsBetween(line, cursorAtEnd, { row: 0, col: 9 })).toBe(-6);
  });
  test("the right half of a wide character is that character", () => {
    expect(arrowsBetween(line, cursorAtEnd, { row: 0, col: 10 })).toBe(-6);
  });
  test("to the right from the start of the input", () => {
    expect(arrowsBetween(line, { row: 0, col: 2 }, { row: 0, col: 11 })).toBe(7); // the 7 characters e c h o ' ' w1 w2, to before w3
  });
  test("past the end of the text stops at the end", () => {
    expect(arrowsBetween(line, { row: 0, col: 2 }, { row: 0, col: 29 })).toBe(12); // the 12 from e onward out of 14 characters
    expect(arrowsBetween(line, cursorAtEnd, { row: 0, col: 25 })).toBe(0);
  });
  test("clicking where the cursor is sends nothing", () => {
    expect(arrowsBetween(line, { row: 0, col: 7 }, { row: 0, col: 8 })).toBe(0);
  });
});

describe("arrowsBetween — a wrapped line", () => {
  // 8 columns: the four wide characters in the first string fill row 1, the other two are on row 2.
  const rows = [row("あいうえ", 8), row("おか", 8)];
  test("counts characters across the wrap", () => {
    expect(arrowsBetween(rows, { row: 1, col: 4 }, { row: 0, col: 2 })).toBe(-5); // to before the second character
  });
  test("a gap left where a wide character did not fit is not a character", () => {
    // 7 columns: the third wide character does not fit after "abc" plus two, so it wraps (column 6 of row 1
    // is empty).
    const gap = [
      [...row("abcあい", 6), { width: 1, empty: true }],
      row("う", 7),
    ];
    expect(arrowsBetween(gap, { row: 1, col: 2 }, { row: 0, col: 3 })).toBe(-3); // to before the first wide character: three characters back
  });
});

describe("arrowKeys", () => {
  test("normal and application cursor modes", () => {
    expect(arrowKeys(2, false)).toBe("\x1b[C\x1b[C");
    expect(arrowKeys(-1, false)).toBe("\x1b[D");
    expect(arrowKeys(-2, true)).toBe("\x1bOD\x1bOD");
    expect(arrowKeys(0, false)).toBe("");
  });
});
