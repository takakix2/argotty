import { describe, expect, test } from "bun:test";
import { comboMatches, formatCombo, matchPaneDefault, matchShortcut, parseCombo, readKeybind, resolvePaneShortcut, resolveShortcut } from "../../src/keymap";

// matchShortcut reads only e.key and the modifiers, so plain values are enough.
const key = (k: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) =>
  ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe("the board (BOARD.md sidebar)", () => {
  test("macOS: Cmd+B, as VS Code's sidebar", () => {
    expect(matchShortcut(key("b", { metaKey: true }), true)).toBe("toggleBoard");
  });
  test("Linux / Windows: Ctrl+Shift+B", () => {
    expect(matchShortcut(key("B", { ctrlKey: true, shiftKey: true }), false)).toBe("toggleBoard");
  });
  // Keys the terminal needs are not taken: Alt+B is "back one word" in bash etc., Ctrl+B is the tmux prefix /
  // readline's back one character.
  test("Alt+B and Ctrl+B stay with the terminal", () => {
    expect(matchShortcut(key("b", { altKey: true }), false)).toBeNull();
    expect(matchShortcut(key("b", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("b", { ctrlKey: true }), true)).toBeNull();
  });
});

describe("the footer (B for the side, J for the bottom)", () => {
  test("macOS: Cmd+J / Linux and Windows: Ctrl+Shift+J", () => {
    expect(matchShortcut(key("j", { metaKey: true }), true)).toBe("toggleFooter");
    expect(matchShortcut(key("J", { ctrlKey: true, shiftKey: true }), false)).toBe("toggleFooter");
  });
  // The shell needs Ctrl+J as newline (LF).
  test("Ctrl+J stays with the terminal", () => {
    expect(matchShortcut(key("j", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("j", { ctrlKey: true }), true)).toBeNull();
  });
  test("can be moved or taken off in [keybind]", () => {
    expect(readKeybind({ toggleFooter: "" }).get("toggleFooter")).toBeNull();
  });
});

describe("to the board's changes and back", () => {
  test("macOS: Cmd+Shift+G / Linux and Windows: Ctrl+Shift+G", () => {
    expect(matchShortcut(key("g", { metaKey: true, shiftKey: true }), true)).toBe("focusGit");
    expect(matchShortcut(key("G", { ctrlKey: true, shiftKey: true }), false)).toBe("focusGit");
  });
  // Ctrl+G is "abort" in readline / emacs; ⌘G is "find next".
  test("Ctrl+G and Cmd+G stay where they were", () => {
    expect(matchShortcut(key("g", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("g", { metaKey: true }), true)).toBeNull();
  });
  test("[keybind] moves it or turns it off", () => {
    const moved = readKeybind({ focusGit: "ctrl+shift+e" });
    expect(resolveShortcut(key("E", { ctrlKey: true, shiftKey: true }), false, moved)).toBe("focusGit");
    expect(resolveShortcut(key("G", { ctrlKey: true, shiftKey: true }), false, moved)).toBeNull();
    expect(resolveShortcut(key("G", { ctrlKey: true, shiftKey: true }), false, readKeybind({ focusGit: "" }))).toBeNull();
  });
});

describe("keys the terminal needs", () => {
  test("Ctrl+C stays SIGINT on Linux / Windows (copy is Ctrl+Shift+C)", () => {
    expect(matchShortcut(key("c", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("C", { ctrlKey: true, shiftKey: true }), false)).toBe("copy");
  });
});

describe("find in the pane", () => {
  test("macOS: Cmd+F", () => {
    expect(matchShortcut(key("f", { metaKey: true }), true)).toBe("find");
  });
  test("Linux / Windows: Ctrl+Shift+F", () => {
    expect(matchShortcut(key("F", { ctrlKey: true, shiftKey: true }), false)).toBe("find");
  });
  // Ctrl+F is readline's "forward one character" (and page down in less / vim): leave it to the terminal.
  test("Ctrl+F stays with the terminal", () => {
    expect(matchShortcut(key("f", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("f", { ctrlKey: true }), true)).toBeNull();
  });
});

describe("go to a tab by number", () => {
  test("macOS: Cmd+1..9", () => {
    expect(matchShortcut(key("1", { metaKey: true }), true)).toBe("goToTab1");
    expect(matchShortcut(key("9", { metaKey: true }), true)).toBe("goToTab9");
  });
  test("Linux / Windows: Alt+1..9 (as GNOME Terminal and Ghostty)", () => {
    expect(matchShortcut(key("3", { altKey: true }), false)).toBe("goToTab3");
  });
  test("by the physical key when a layout turns the digit into another character", () => {
    const e = { ...key("¡", { altKey: true }), code: "Digit1" } as KeyboardEvent;
    expect(matchShortcut(e, false)).toBe("goToTab1");
  });
  test("0, Shift and Ctrl do not go to a tab", () => {
    expect(matchShortcut(key("0", { metaKey: true }), true)).toBe("zoomReset"); // ⌘0 resets the font size
    expect(matchShortcut(key("1", { altKey: true, shiftKey: true }), false)).toBeNull();
    expect(matchShortcut(key("1", { ctrlKey: true }), false)).toBeNull();
    expect(matchShortcut(key("1"), false)).toBeNull();
  });
});


describe("[keybind] in config.toml", () => {
  test("reads a combo", () => {
    expect(parseCombo("ctrl+shift+f")).toEqual({ ctrl: true, shift: true, alt: false, meta: false, key: "f" });
    expect(parseCombo("Cmd+,")).toEqual({ ctrl: false, shift: false, alt: false, meta: true, key: "," });
    expect(parseCombo("ctrl+comma")?.key).toBe(",");
    expect(parseCombo("ctrl++")?.key).toBe("+");
    expect(parseCombo("alt+pagedown")?.key).toBe("pagedown");
    expect(parseCombo("option+1")).toEqual({ ctrl: false, shift: false, alt: true, meta: false, key: "1" });
  });
  test("what cannot be read is null", () => {
    for (const s of ["", "ctrl", "ctrl+a+b", "ctrl+banana", "hyper+x"]) expect(parseCombo(s), s).toBeNull();
  });
  test("modifiers match exactly; letters and digits by the physical key too", () => {
    const c = parseCombo("ctrl+shift+f")!;
    expect(comboMatches(c, key("F", { ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(comboMatches(c, key("F", { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false);
    expect(comboMatches(c, { ...key("ƒ", { ctrlKey: true, shiftKey: true }), code: "KeyF" } as KeyboardEvent)).toBe(true);
  });
  test("formats for the Help list", () => {
    expect(formatCombo(parseCombo("ctrl+shift+f")!)).toBe("Ctrl+Shift+F");
    expect(formatCombo(parseCombo("cmd+pagedown")!)).toBe("Cmd+Pagedown");
    // Same order as the hand-written Help lines (`Cmd+Shift+W`): Cmd first, Shift last (regardless of the
    // order written).
    expect(formatCombo(parseCombo("cmd+shift+g")!)).toBe("Cmd+Shift+G");
    expect(formatCombo(parseCombo("shift+cmd+g")!)).toBe("Cmd+Shift+G");
    expect(formatCombo(parseCombo("shift+alt+ctrl+x")!)).toBe("Ctrl+Alt+Shift+X");
  });
  test("an override moves an action: the new key works, the old one does not, the others stay", () => {
    const o = readKeybind({ find: "ctrl+alt+f" });
    expect(resolveShortcut(key("f", { ctrlKey: true, altKey: true }), false, o)).toBe("find");
    expect(resolveShortcut(key("F", { ctrlKey: true, shiftKey: true }), false, o)).toBeNull(); // the old key is released
    expect(resolveShortcut(key("B", { ctrlKey: true, shiftKey: true }), false, o)).toBe("toggleBoard"); // others unchanged
  });
  test('"" unbinds an action', () => {
    const o = readKeybind({ toggleBoard: "" });
    expect(resolveShortcut(key("B", { ctrlKey: true, shiftKey: true }), false, o)).toBeNull();
  });
  test("an unknown action or an unreadable combo is ignored (the default stays)", () => {
    const o = readKeybind({ fly: "ctrl+x", find: "ctrl+banana" });
    expect(o.size).toBe(0);
    expect(resolveShortcut(key("F", { ctrlKey: true, shiftKey: true }), false, o)).toBe("find");
  });
  test("without overrides it is the default table", () => {
    expect(resolveShortcut(key("t", { metaKey: true }), true, new Map())).toBe("newTab");
  });
});

describe("pane actions in [keybind]", () => {
  test("the default pane keys, per OS (the table panes.ts used to hold)", () => {
    expect(matchPaneDefault(key("H", { altKey: true, shiftKey: true }), false)).toBe("splitRight");
    expect(matchPaneDefault(key("V", { altKey: true, shiftKey: true }), false)).toBe("splitDown");
    expect(matchPaneDefault(key("ArrowLeft", { altKey: true }), false)).toBe("focusPaneLeft");
    expect(matchPaneDefault(key("ArrowUp", { altKey: true, shiftKey: true }), false)).toBe("resizePaneUp");
    expect(matchPaneDefault(key("k", { altKey: true }), false)).toBe("closePane");
    expect(matchPaneDefault(key("z", { altKey: true }), false)).toBe("zoomPane");
    expect(matchPaneDefault(key("o", { altKey: true }), false)).toBe("rotatePanes");
    expect(matchPaneDefault(key("d", { metaKey: true }), true)).toBe("splitRight");
    expect(matchPaneDefault(key("D", { metaKey: true, shiftKey: true }), true)).toBe("splitDown");
    expect(matchPaneDefault(key("ArrowRight", { metaKey: true, altKey: true }), true)).toBe("focusPaneRight");
    expect(matchPaneDefault(key("ArrowDown", { metaKey: true, ctrlKey: true }), true)).toBe("resizePaneDown");
    expect(matchPaneDefault(key("w", { metaKey: true }), true)).toBe("closePane");
    expect(matchPaneDefault(key("W", { metaKey: true, shiftKey: true }), true)).toBeNull(); // closeTab handles it
    expect(matchPaneDefault(key("Enter", { metaKey: true, shiftKey: true }), true)).toBe("zoomPane");
    expect(matchPaneDefault(key("a"), false)).toBeNull();
  });
  test("a pane action moves: the new key works, the old one does not", () => {
    const o = readKeybind({ splitRight: "ctrl+alt+d", focusPaneLeft: "alt+h" });
    expect(resolvePaneShortcut(key("d", { ctrlKey: true, altKey: true }), false, o)).toBe("splitRight");
    expect(resolvePaneShortcut(key("H", { altKey: true, shiftKey: true }), false, o)).toBeNull();
    expect(resolvePaneShortcut(key("h", { altKey: true }), false, o)).toBe("focusPaneLeft");
    expect(resolvePaneShortcut(key("ArrowLeft", { altKey: true }), false, o)).toBeNull();
    expect(resolvePaneShortcut(key("ArrowRight", { altKey: true }), false, o)).toBe("focusPaneRight"); // other directions unchanged
  });
  test('"" unbinds a pane action', () => {
    const o = readKeybind({ zoomPane: "" });
    expect(resolvePaneShortcut(key("z", { altKey: true }), false, o)).toBeNull();
  });
  test("arrow names: left / right / up / down, and they format as arrows", () => {
    const c = parseCombo("ctrl+alt+left")!;
    expect(c.key).toBe("arrowleft");
    expect(comboMatches(c, key("ArrowLeft", { ctrlKey: true, altKey: true }))).toBe(true);
    expect(formatCombo(c)).toBe("Ctrl+Alt+←");
  });
  test("an override wins over another family's default — only one action fires", () => {
    // Alt+Z zooms the pane by default. Bound to find, only find fires.
    const o = readKeybind({ find: "alt+z" });
    expect(resolveShortcut(key("z", { altKey: true }), false, o)).toBe("find");
    expect(resolvePaneShortcut(key("z", { altKey: true }), false, o)).toBeNull();
    // The other way round: a pane action on Ctrl+Shift+F (find by default).
    const p = readKeybind({ splitDown: "ctrl+shift+f" });
    expect(resolvePaneShortcut(key("F", { ctrlKey: true, shiftKey: true }), false, p)).toBe("splitDown");
    expect(resolveShortcut(key("F", { ctrlKey: true, shiftKey: true }), false, p)).toBeNull();
  });
});

describe("moving the tab", () => {
  test("macOS: Cmd+Shift+arrows", () => {
    expect(matchShortcut(key("ArrowLeft", { metaKey: true, shiftKey: true }), true)).toBe("moveTabLeft");
    expect(matchShortcut(key("ArrowRight", { metaKey: true, shiftKey: true }), true)).toBe("moveTabRight");
  });
  test("Linux / Windows: Ctrl+Shift+PgUp / PgDn", () => {
    expect(matchShortcut(key("PageUp", { ctrlKey: true, shiftKey: true }), false)).toBe("moveTabLeft");
    expect(matchShortcut(key("PageDown", { ctrlKey: true, shiftKey: true }), false)).toBe("moveTabRight");
  });
  // Programs select by word with these.
  test("Ctrl+Shift+arrows stay with the terminal", () => {
    expect(matchShortcut(key("ArrowLeft", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
    expect(matchPaneDefault(key("ArrowLeft", { ctrlKey: true, shiftKey: true }), false)).toBeNull();
  });
});
