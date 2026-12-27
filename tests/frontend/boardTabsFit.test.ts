import { describe, expect, test } from "bun:test";
import { boardMinWidth, boardWidthFor, hideTabCounts, whereWidth } from "../../src/boardTabsFit";

describe("the board's tab row is not cut", () => {
  const sizes = { fixed: 401.2, counts: 22 };
  test("the board is at least as wide as the row, counts included", () => {
    expect(boardMinWidth(sizes, 240)).toBe(424);
    expect(boardMinWidth({ fixed: 100, counts: 0 }, 240)).toBe(240);
  });
  test("a wider choice is kept; a narrower one grows to the row", () => {
    expect(boardWidthFor(500, 424, 1000, 240)).toBe(500);
    expect(boardWidthFor(420, 424, 1000, 240)).toBe(424);
  });
  test("a narrow window caps the growth, never below the floor", () => {
    expect(boardWidthFor(300, 424, 380, 240)).toBe(380);
    expect(boardWidthFor(200, 424, 100, 240)).toBe(240);
  });
  test("the pane location has room, up to a limit", () => {
    expect(whereWidth(0)).toBe(0);
    expect(whereWidth(34.2)).toBe(35);
    expect(whereWidth(90)).toBe(48);
  });
  test("counts go first when the row does not fit", () => {
    expect(hideTabCounts(424, sizes)).toBe(false);
    expect(hideTabCounts(380, sizes)).toBe(true);
  });
});
