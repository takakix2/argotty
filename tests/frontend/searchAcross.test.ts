import { describe, expect, test } from "bun:test";
import { findAcross, type Row } from "../../src/searchAcross";

/** A string as one row (wide characters take 2 columns). */
function row(s: string, wrapped = false): Row {
  const chars: string[] = [];
  const cols: number[] = [];
  const widths: number[] = [];
  let x = 0;
  for (const c of s) {
    const w = /[　-鿿＀-￯]/.test(c) ? 2 : 1;
    chars.push(c);
    cols.push(x);
    widths.push(w);
    x += w;
  }
  return { chars, cols, widths, wrapped };
}

describe("findAcross", () => {
  test("a sentence a TUI broke over two lines is found, indent and all", () => {
    const rows = [row("  ⎿  the box sits in the pane it   "), row("     searches, and a space")];
    expect(findAcross(rows, "in the pane it searches")).toEqual([{ row: 0, col: 18, endRow: 1, endCol: 13, spans: [{ row: 0, from: 18, to: 32 }, { row: 1, from: 5, to: 13 }] }]);
  });

  test("Japanese broken without a space is found", () => {
    const rows = [row("窓を起こ"), row("  し直す必要")];
    expect(findAcross(rows, "起こし直す")).toEqual([{ row: 0, col: 4, endRow: 1, endCol: 8, spans: [{ row: 0, from: 4, to: 8 }, { row: 1, from: 2, to: 8 }] }]);
  });

  test("a space finds a non-breaking space; case is ignored", () => {
    expect(findAcross([row("push して")], "PUSH して")).toHaveLength(1);
  });

  test("the terminal's own wrap joins with nothing between", () => {
    expect(findAcross([row("abc"), row("def", true)], "cd")).toEqual([{ row: 0, col: 2, endRow: 1, endCol: 1, spans: [{ row: 0, from: 2, to: 3 }, { row: 1, from: 0, to: 1 }] }]);
  });

  test("everything else is literal, and nothing is found for nothing", () => {
    expect(findAcross([row("axb")], "a.b")).toEqual([]);
    expect(findAcross([row("a.b")], "a.b")).toHaveLength(1);
    expect(findAcross([row("abc")], "   ")).toEqual([]);
  });
});
