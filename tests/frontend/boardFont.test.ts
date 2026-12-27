// The board's own font size (`boardFont.ts`).
//
// 0 means "no value of its own", so a config.toml without the key behaves like one that never set it.

import { describe, expect, test } from "bun:test";
import { BOARD_FONT_SIZE_MAX, BOARD_FONT_SIZE_MIN, boardColors, boardEffectivePx, boardFontPx, nextBoardFontSize } from "../../src/boardFont";

describe("boardFontPx", () => {
  test("0 or missing has no board size of its own", () => {
    expect(boardFontPx(0)).toBeNull();
    expect(boardFontPx(undefined)).toBeNull();
    expect(boardFontPx(-3)).toBeNull();
    expect(boardFontPx(Number.NaN)).toBeNull();
  });
  test("a value is the board's own size, kept in range", () => {
    expect(boardFontPx(22)).toBe(22);
    expect(boardFontPx(3)).toBe(BOARD_FONT_SIZE_MIN);
    expect(boardFontPx(99)).toBe(BOARD_FONT_SIZE_MAX);
  });
  test("can go past the UI font's ceiling of 16", () => {
    expect(boardFontPx(24)).toBe(24);
  });
});

describe("nextBoardFontSize", () => {
  test("the first zoom starts from the terminal size the board was showing", () => {
    expect(nextBoardFontSize(0, 16, 1)).toBe(14); // 16 × 0.8 = 12.8 → 13, +1
    expect(nextBoardFontSize(0, 14, -1)).toBe(10); // 14 × 0.8 = 11.2 → 11, −1
  });
  test("later zooms start from the board's own size", () => {
    expect(nextBoardFontSize(22, 16, 1)).toBe(23);
  });
  test("reset goes back to following the terminal font", () => {
    expect(nextBoardFontSize(22, 16, "reset")).toBe(0);
  });
  test("stops at the ends", () => {
    expect(nextBoardFontSize(BOARD_FONT_SIZE_MAX, 16, 1)).toBe(BOARD_FONT_SIZE_MAX);
    expect(nextBoardFontSize(BOARD_FONT_SIZE_MIN, 16, -1)).toBe(BOARD_FONT_SIZE_MIN);
  });
});


describe("boardEffectivePx", () => {
  test("without a board size the board follows the terminal font, a little smaller", () => {
    expect(boardEffectivePx(0, 23)).toBe(18);
    expect(boardEffectivePx(0, 18)).toBe(14);
    expect(boardEffectivePx(undefined, 14)).toBe(11);
  });
  test("a board size of its own wins", () => {
    expect(boardEffectivePx(16, 23)).toBe(16);
  });
  test("the terminal size is kept in the board's range", () => {
    expect(boardEffectivePx(0, 99)).toBe(BOARD_FONT_SIZE_MAX);
    expect(boardEffectivePx(0, 2)).toBe(BOARD_FONT_SIZE_MIN);
    expect(boardEffectivePx(0, Number.NaN)).toBe(11);
  });
});

describe("boardColors", () => {
  test("text is the terminal's foreground, the mark is the cursor colour", () => {
    expect(boardColors({ foreground: "#839496", cursor: "#93A1A1", blue: "#268BD2" })).toEqual({ fg: "#839496", accent: "#93A1A1" });
  });
  test("without a cursor colour the mark is blue; without anything, the old defaults", () => {
    expect(boardColors({ foreground: "#fff", blue: "#268BD2" }).accent).toBe("#268BD2");
    expect(boardColors({})).toEqual({ fg: "#E2E8F0", accent: "#A3E635" });
  });
});
