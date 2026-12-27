import { describe, expect, test } from "bun:test";
import { insideSpace, keyPath, matchSpaceShortcut, pickAll, pickedRoots, pickOnClick, SUB, type Picked } from "../../src/spaceSelection";

const none: Picked = { keys: new Set(), anchor: null };
const order = ["a/", "a/x.png", "a/y.png", `a/y.png${SUB}cmd0`, "b.txt", "c.md"];
const plain = { toggle: false, range: false };
const toggle = { toggle: true, range: false };
const range = { toggle: false, range: true };

describe("picking rows in the space tab", () => {
  test("a plain click picks one; Ctrl adds and removes; Shift takes the range from the anchor", () => {
    let p = pickOnClick(none, "a/x.png", plain, order);
    expect([...p.keys]).toEqual(["a/x.png"]);
    p = pickOnClick(p, "c.md", toggle, order);
    expect([...p.keys].sort()).toEqual(["a/x.png", "c.md"]);
    p = pickOnClick(p, "a/x.png", toggle, order);
    expect([...p.keys]).toEqual(["c.md"]);
    // The last Ctrl click is the anchor (as Explorer / Finder): the range runs from a/x.png.
    p = pickOnClick(p, "b.txt", range, order);
    expect([...p.keys]).toEqual(["a/x.png", "a/y.png", "b.txt"]);
    expect(p.anchor).toBe("a/x.png");
  });

  test("Shift with no anchor is a plain click; a command inside a note is never part of a range", () => {
    expect([...pickOnClick(none, "b.txt", range, order).keys]).toEqual(["b.txt"]);
    expect([...pickAll(order).keys]).toEqual(["a/", "a/x.png", "a/y.png", "b.txt", "c.md"]);
  });

  test("what is acted on: a picked folder carries what is under it; a command stands for its note", () => {
    expect(pickedRoots(["a/", "a/x.png", "b.txt"])).toEqual(["a/", "b.txt"]);
    expect(pickedRoots([`c.md${SUB}cmd1`, "c.md"])).toEqual(["c.md"]);
    expect(pickedRoots(["A/", "a/x.png"])).toEqual(["A/"]);
    expect(pickedRoots(["ab.txt", "a/"])).toEqual(["a/", "ab.txt"]);
    expect(keyPath("a/")).toBe("a");
    expect(keyPath("a/x.png")).toBe("a/x.png");
  });

  test("a path from the clipboard or a drop is inside the space or not", () => {
    expect(insideSpace("/h/.argo/space", "/h/.argo/space/a/x.png", false)).toBe("a/x.png");
    expect(insideSpace("/h/.argo/space", "/h/.argo/spaceship/x", false)).toBeNull();
    expect(insideSpace("/h/.argo/space", "/h/.argo/space", false)).toBeNull();
    expect(insideSpace("C:\\Users\\u\\.argo\\space", "c:\\users\\u\\.argo\\space\\a\\x.png", true)).toBe("a/x.png");
    expect(insideSpace("", "/x", false)).toBeNull();
  });
});

const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing", boolean>> = {}) =>
  ({ key: k, keyCode: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...mods }) as KeyboardEvent;

describe("the space tab's keys", () => {
  test("Ctrl on Linux / Windows, ⌘ on a Mac", () => {
    expect(matchSpaceShortcut(key("c", { ctrlKey: true }), false)).toBe("copy");
    expect(matchSpaceShortcut(key("X", { ctrlKey: true }), false)).toBe("cut");
    expect(matchSpaceShortcut(key("v", { metaKey: true }), true)).toBe("paste");
    expect(matchSpaceShortcut(key("a", { metaKey: true }), true)).toBe("selectAll");
    expect(matchSpaceShortcut(key("c", { metaKey: true }), false)).toBeNull();
    expect(matchSpaceShortcut(key("c", { ctrlKey: true }), true)).toBeNull();
  });

  test("Ctrl+Shift+C / V stay the terminal's copy and paste; typing is left alone", () => {
    expect(matchSpaceShortcut(key("C", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(matchSpaceShortcut(key("c"), false)).toBeNull();
    expect(matchSpaceShortcut(key("c", { ctrlKey: true, isComposing: true }), false)).toBeNull();
  });

  test("Delete, ⌘⌫ on a Mac, and Escape", () => {
    expect(matchSpaceShortcut(key("Delete"), false)).toBe("delete");
    expect(matchSpaceShortcut(key("Backspace", { metaKey: true }), true)).toBe("delete");
    expect(matchSpaceShortcut(key("Backspace", { ctrlKey: true }), false)).toBeNull();
    expect(matchSpaceShortcut(key("Escape"), false)).toBe("clear");
    expect(matchSpaceShortcut(key("Delete", { shiftKey: true }), false)).toBeNull();
  });
});
