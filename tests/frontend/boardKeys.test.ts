import { describe, expect, test } from "bun:test";
import { matchBoardKey, moveSelection } from "../../src/boardKeys";

const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing", boolean>> = {}) =>
  ({ key: k, keyCode: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent;

describe("keys on the board", () => {
  test("move, open, back", () => {
    expect(["j", "ArrowDown", "k", "ArrowUp", "g", "G"].map((k) => matchBoardKey(key(k)))).toEqual(["down", "down", "up", "up", "first", "last"]);
    expect(["Enter", "l", "h", "Escape"].map((k) => matchBoardKey(key(k)))).toEqual(["open", "open", "back", "escape"]);
  });
  test("tabs by number and [ ], the tree with ` or t (` is Shift+@ on a JIS keyboard)", () => {
    expect(["1", "4", "[", "]", "`", "t", "r"].map((k) => matchBoardKey(key(k)))).toEqual(["tab1", "tab4", "prevTab", "nextTab", "toggleTree", "toggleTree", "reload"]);
  });
  test("Ctrl+D / Ctrl+U scroll by half, as vim and less", () => {
    expect(matchBoardKey(key("d", { ctrlKey: true }))).toBe("halfDown");
    expect(matchBoardKey(key("u", { ctrlKey: true }))).toBe("halfUp");
  });
  // Pane operations (Alt+arrow) and copy (⌘C) are handled by the window's capture; taking them here would
  // break them while on the board.
  test("keys with Alt / Cmd / Ctrl+Shift are left for the window's shortcuts", () => {
    expect(matchBoardKey(key("ArrowDown", { altKey: true }))).toBeNull();
    expect(matchBoardKey(key("c", { metaKey: true }))).toBeNull();
    expect(matchBoardKey(key("G", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(matchBoardKey(key("j", { ctrlKey: true }))).toBeNull();
  });
  test("nothing while an IME is composing", () => {
    expect(matchBoardKey(key("j", { isComposing: true }))).toBeNull();
    expect(matchBoardKey({ ...key("j"), keyCode: 229 } as KeyboardEvent)).toBeNull();
  });
});

describe("moving the selection by key, not by index", () => {
  const keys = ["a", "b", "c"];
  test("down / up stop at the ends", () => {
    expect(moveSelection(keys, "a", "down")).toBe("b");
    expect(moveSelection(keys, "c", "down")).toBe("c");
    expect(moveSelection(keys, "a", "up")).toBe("a");
  });
  test("nothing chosen yet: down starts at the top, up at the bottom", () => {
    expect(moveSelection(keys, null, "down")).toBe("a");
    expect(moveSelection(keys, null, "up")).toBe("c");
    expect(moveSelection(keys, "gone", "down")).toBe("a");
  });
  test("first / last, and an empty list", () => {
    expect([moveSelection(keys, "b", "first"), moveSelection(keys, "b", "last")]).toEqual(["a", "c"]);
    expect(moveSelection([], null, "down")).toBeNull();
  });
});
