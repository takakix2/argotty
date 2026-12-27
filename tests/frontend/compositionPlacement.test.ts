// Where the composing (IME) text is shown.
//
// The numbers are for a narrow terminal: 402px, one character about 9px (full width takes 2 columns, about
// 18px). A 17-column prompt is about 153px.

import { describe, expect, test } from "bun:test";
import { compositionLeft, compositionScrollLeft } from "../../src/compositionPlacement";

const phone = { containerWidth: 402 };
const afterPrompt = 153;

describe("compositionLeft", () => {
  // A short composition appears at the input position, not at the start of the prompt.
  test("a composition that does not overflow sits at the cursor", () => {
    expect(compositionLeft({ ...phone, cursorLeft: afterPrompt, viewWidth: 54 })).toBe(afterPrompt);
  });

  test("one that does not fit right of the cursor but fits the terminal is right-aligned", () => {
    // 15 full-width characters = 270px. 153 + 270 = 423 > 402 => 402 − 270 = 132
    expect(compositionLeft({ ...phone, cursorLeft: afterPrompt, viewWidth: 270 })).toBe(132);
  });

  // A composition wider than the terminal sits at left 0.
  test("one as wide as the terminal starts at left 0", () => {
    expect(compositionLeft({ ...phone, cursorLeft: afterPrompt, viewWidth: 402 })).toBe(0);
  });

  test("the right-aligned position is never right of the cursor", () => {
    expect(compositionLeft({ ...phone, cursorLeft: 10, viewWidth: 54 })).toBe(10);
  });

  test("0 while xterm has not set left yet (NaN)", () => {
    expect(compositionLeft({ ...phone, cursorLeft: Number.NaN, viewWidth: 54 })).toBe(0);
  });

  test("0 while the terminal width is 0 (not drawn yet)", () => {
    expect(compositionLeft({ containerWidth: 0, cursorLeft: afterPrompt, viewWidth: 54 })).toBe(0);
  });
});

// A composition wider than the terminal does not wrap: the start is hidden and the end stays visible.
describe("compositionScrollLeft", () => {
  test("from the start (0) when it fits", () => {
    expect(compositionScrollLeft(300, 402)).toBe(0);
    expect(compositionScrollLeft(402, 402)).toBe(0);
  });

  // 30 full-width characters (about 540px) in 402px: shift 138px so the end being typed is visible.
  test("scrolls by the overflow to show the end", () => {
    expect(compositionScrollLeft(540, 402)).toBe(138);
  });
});
