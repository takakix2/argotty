// Text inserted into a pane when files are dropped on it (`fileDrop.ts`).
//
// Why: paths contain spaces, non-ASCII and symbols (screenshot names often do). With wrong quoting the shell
// splits
// them into separate words, and tools cannot read them as images. A path with a newline would be Enter outside the
// bracketed-paste wrapper.

import { describe, expect, test } from "bun:test";
import { dropText, isOutlined, quotePath, quoteStyleFor } from "../../src/fileDrop";

describe("isOutlined", () => {
  // The events as they come, and whether the outline is there after the last one.
  const after = (...types: Parameters<typeof isOutlined>[0][]) => isOutlined(types[types.length - 1]!);

  test("while a file is over the window, and not after it left or was dropped", () => {
    expect(after("enter", "over", "over")).toBe(true);
    expect(after("enter", "over", "leave")).toBe(false);
    expect(after("enter", "over", "drop")).toBe(false);
  });

  test("a file that passed too quickly leaves nothing behind: `enter` comes late, and no `leave`", () => {
    expect(after("enter")).toBe(false);
  });
});

describe("quoteStyleFor", () => {
  test("names the shell from the path it was started as", () => {
    expect(quoteStyleFor("/bin/bash", false)).toBe("posix");
    expect(quoteStyleFor("/home/u/.local/bin/hsh", false)).toBe("posix");
    expect(quoteStyleFor("C:\\Program Files\\PowerShell\\7\\pwsh.exe", true)).toBe("powershell");
    expect(quoteStyleFor("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", true)).toBe("powershell");
    expect(quoteStyleFor("C:\\Windows\\System32\\cmd.exe", true)).toBe("cmd");
    expect(quoteStyleFor("C:\\Program Files\\Git\\bin\\bash.exe", true)).toBe("posix");
  });
  test("falls back to the OS's default shell when it is not known", () => {
    expect(quoteStyleFor(undefined, false)).toBe("posix");
    expect(quoteStyleFor(undefined, true)).toBe("powershell");
  });
});

describe("quotePath — posix", () => {
  test("a plain path is left as it is", () => {
    expect(quotePath("/home/u/a.png", "posix")).toBe("/home/u/a.png");
  });
  test("spaces are escaped like Ghostty and iTerm do", () => {
    expect(quotePath("/home/u/Pictures/Screenshots/Screenshot From 2026-11-18 16-51-05.png", "posix")).toBe(
      "/home/u/Pictures/Screenshots/Screenshot\\ From\\ 2026-11-18\\ 16-51-05.png",
    );
  });
  test("Japanese is not escaped", () => {
    expect(quotePath("/home/u/スクリーンショット.png", "posix")).toBe("/home/u/スクリーンショット.png");
  });
  test("shell metacharacters are escaped", () => {
    expect(quotePath("/t/a'b\"c$(d)&e;f|g*h?[i]!j`k\\l", "posix")).toBe(
      "/t/a\\'b\\\"c\\$\\(d\\)\\&e\\;f\\|g\\*h\\?\\[i\\]\\!j\\`k\\\\l",
    );
  });
  test("a path with a control character is refused, not escaped", () => {
    expect(quotePath("/t/a\nrm -rf ~", "posix")).toBeNull();
    expect(quotePath("/t/a\tb", "posix")).toBeNull();
    expect(quotePath("", "posix")).toBeNull();
  });
});

describe("quotePath — Windows shells", () => {
  test("PowerShell: single quotes only when needed, a quote doubled", () => {
    expect(quotePath("C:\\Users\\u\\a.png", "powershell")).toBe("C:\\Users\\u\\a.png");
    expect(quotePath("C:\\Users\\u\\My Pictures\\a.png", "powershell")).toBe("'C:\\Users\\u\\My Pictures\\a.png'");
    expect(quotePath("C:\\t\\it's.png", "powershell")).toBe("'C:\\t\\it''s.png'");
    expect(quotePath("C:\\t\\a$b.png", "powershell")).toBe("'C:\\t\\a$b.png'");
  });
  test("cmd: double quotes only when needed", () => {
    expect(quotePath("C:\\Users\\u\\a.png", "cmd")).toBe("C:\\Users\\u\\a.png");
    expect(quotePath("C:\\Users\\u\\My Pictures\\a.png", "cmd")).toBe('"C:\\Users\\u\\My Pictures\\a.png"');
  });
});

describe("dropText", () => {
  test("several paths are joined by a space and end in one (no Enter)", () => {
    const { text, skipped } = dropText(["/a b.png", "/c.png"], "posix");
    expect(text).toBe("/a\\ b.png /c.png ");
    expect(text).not.toMatch(/[\r\n]/);
    expect(skipped).toEqual([]);
  });
  test("a refused path is reported, the others still go in", () => {
    expect(dropText(["/ok.png", "/bad\n.png"], "posix")).toEqual({ text: "/ok.png ", skipped: ["/bad\n.png"] });
  });
  test("nothing to insert is an empty string", () => {
    expect(dropText(["/bad\n.png"], "posix").text).toBe("");
  });
});
