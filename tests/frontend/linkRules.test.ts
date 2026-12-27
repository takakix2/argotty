// Whether a terminal link is opened (`linkRules.ts`).
//
// Why it matters: a plain click is used for selection and for moving the cursor in the line being typed, so
// only Ctrl / ⌘ + click opens. Only http(s) targets are allowed (OSC 8 text can differ from its target, so
// `file:` and `javascript:` are rejected before being shown).

import { describe, expect, test } from "bun:test";
import { isWebUrl, wantsOpen } from "../../src/linkRules";

describe("wantsOpen", () => {
  test("Ctrl+click on Linux / Windows, Cmd+click on macOS", () => {
    expect(wantsOpen({ ctrlKey: true, metaKey: false }, false)).toBe(true);
    expect(wantsOpen({ ctrlKey: false, metaKey: true }, true)).toBe(true);
  });
  test("a plain click never opens (it selects, or moves the cursor)", () => {
    expect(wantsOpen({ ctrlKey: false, metaKey: false }, false)).toBe(false);
    expect(wantsOpen({ ctrlKey: false, metaKey: false }, true)).toBe(false);
  });
  test("the other platform's modifier does not count", () => {
    expect(wantsOpen({ ctrlKey: false, metaKey: true }, false)).toBe(false);
    expect(wantsOpen({ ctrlKey: true, metaKey: false }, true)).toBe(false);
  });
});

describe("isWebUrl", () => {
  test("http and https go out", () => {
    expect(isWebUrl("https://example.com/a")).toBe(true);
    expect(isWebUrl("HTTP://example.com")).toBe(true);
  });
  test("nothing else does", () => {
    for (const u of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "ssh://host", "httpx://h", ""]) {
      expect(isWebUrl(u), u).toBe(false);
    }
  });
});
