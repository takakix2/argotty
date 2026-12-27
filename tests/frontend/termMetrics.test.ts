// The terminal's line height and scrollback lines (`termMetrics.ts`).
//
// Why: config.toml is also edited by hand. Passing out-of-range values to xterm (line height 5, scrollback 0 or
// 100 million) overlaps glyphs, loses scrollback or eats memory. The defaults are the current look (line height
// 1.0) and 10,000, so long output does not lose its head.

import { describe, expect, test } from "bun:test";
import { lineHeightOf, scrollbackOf, SCROLLBACK_CHOICES, SCROLLBACK_DEFAULT } from "../../src/termMetrics";

describe("lineHeightOf", () => {
  test("in range, rounded to 0.05", () => {
    expect(lineHeightOf(1.2)).toBe(1.2);
    expect(lineHeightOf("1.33")).toBe(1.35);
  });
  test("kept between 1.0 and 2.0", () => {
    expect(lineHeightOf(0.5)).toBe(1.0);
    expect(lineHeightOf(5)).toBe(2.0);
  });
  test("not a number is the default 1.0 (an old config without the key)", () => {
    expect(lineHeightOf(undefined)).toBe(1.0);
    expect(lineHeightOf("tall")).toBe(1.0);
  });
});

describe("scrollbackOf", () => {
  test("a choice passes", () => {
    for (const n of SCROLLBACK_CHOICES) expect(scrollbackOf(n)).toBe(n);
    expect(scrollbackOf("50000")).toBe(50_000);
  });
  test("anything else is the default", () => {
    for (const v of [0, -1, 123, 100_000_000, undefined, "lots"]) expect(scrollbackOf(v)).toBe(SCROLLBACK_DEFAULT);
  });
  test("the default is longer than xterm's 1,000", () => {
    expect(SCROLLBACK_DEFAULT).toBe(10_000);
  });
});
