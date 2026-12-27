import { describe, expect, test } from "bun:test";
import { boardTarget, boardWhere, paneFraction } from "../../src/boardLabel";

describe("paneFraction", () => {
  test("the same i/n as the footer", () => {
    expect(paneFraction(1, 1)).toBe("1/1");
    expect(paneFraction(2, 3)).toBe("2/3");
  });
});

describe("boardTarget", () => {
  const exists = (ids: string[]) => (id: string) => ids.includes(id);
  test("follows the active pane when nothing is pinned", () => {
    expect(boardTarget(null, "a", exists(["a", "b"]))).toEqual({ id: "a", pinned: null });
  });
  test("stays on the pinned pane while it exists", () => {
    expect(boardTarget("b", "a", exists(["a", "b"]))).toEqual({ id: "b", pinned: "b" });
  });
  // Held by pane, not by number: once it closes, follow again (never show some other pane).
  test("a closed pinned pane falls back to following", () => {
    expect(boardTarget("b", "a", exists(["a"]))).toEqual({ id: "a", pinned: null });
  });
});

// The "which pane" text at the right of the tab row.
describe("boardWhere", () => {
  test("a single pane that is followed says nothing", () => {
    expect(boardWhere(1, 1, null, false)).toBe("");
  });
  test("several panes, or a pin, show the fraction", () => {
    expect(boardWhere(2, 3, null, false)).toBe("2/3");
    expect(boardWhere(1, 1, null, true)).toBe("1/1");
  });
  test("a pane in a tab not on screen names the tab", () => {
    expect(boardWhere(1, 2, 2, true)).toBe("Shell 2 · 1/2");
    expect(boardWhere(1, 1, 3, true)).toBe("Shell 3 · 1/1");
  });
});
