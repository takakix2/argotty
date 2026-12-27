// Reading OSC 9;4 (progress reports), `progressRules.ts`.
//
// OSC 9 is shared by three uses: only 9;4 is progress; 9;9 (location) and text (notifications) go to
// other handlers. Senders vary in whether they include a value (`9;4;3` / `9;4;3;0` / `9;4;0;`).

import { describe, expect, test } from "bun:test";
import { PROGRESS_COLORS, PROGRESS_STYLES, parseProgress, progressColorOf, progressStyleOf } from "../../src/progressRules";

describe("parseProgress", () => {
  test("the five states", () => {
    expect(parseProgress("4;0")).toEqual({ state: "clear", value: null });
    expect(parseProgress("4;1;42")).toEqual({ state: "value", value: 42 });
    expect(parseProgress("4;2;80")).toEqual({ state: "error", value: 80 });
    expect(parseProgress("4;3")).toEqual({ state: "indeterminate", value: null });
    expect(parseProgress("4;4;10")).toEqual({ state: "paused", value: 10 });
  });
  test("the spellings senders use", () => {
    expect(parseProgress("4;3;0")).toEqual({ state: "indeterminate", value: null });
    expect(parseProgress("4;0;")).toEqual({ state: "clear", value: null }); // Claude Code's form at startup
    expect(parseProgress("4")).toEqual({ state: "clear", value: null });
    expect(parseProgress("4;2")).toEqual({ state: "error", value: null });
    expect(parseProgress("4;1")).toEqual({ state: "value", value: 0 });
  });
  test("a value is kept between 0 and 100", () => {
    expect(parseProgress("4;1;250")?.value).toBe(100);
  });
  test("not progress: the place, a notification, an unknown state", () => {
    expect(parseProgress("9;C:/Users/u")).toBeNull();
    expect(parseProgress("Build finished")).toBeNull();
    expect(parseProgress("4;7;1")).toBeNull();
    expect(parseProgress("4;x")).toBeNull();
    expect(parseProgress("44;1;2")).toBeNull();
  });
});


describe("the line's style and colour", () => {
  test("a known value passes", () => {
    for (const s of PROGRESS_STYLES) expect(progressStyleOf(s)).toBe(s);
    for (const c of PROGRESS_COLORS) expect(progressColorOf(c)).toBe(c);
  });
  test("anything else is the default (an old config, a typo)", () => {
    expect(progressStyleOf(undefined)).toBe("ghostty");
    expect(progressStyleOf("rainbow")).toBe("ghostty");
    expect(progressColorOf(undefined)).toBe("blue");
    expect(progressColorOf("LED")).toBe("blue");
    expect(progressColorOf("led")).toBe("blue"); // not one of the colours
  });
});
