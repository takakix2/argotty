// How "Copied N characters" counts (`charCount.ts`).
//
// Why: `text.length` counts UTF-16 units, so an emoji is 2 and a family emoji 11, which is not what a person
// counts.

import { describe, expect, test } from "bun:test";
import { countCharacters } from "../../src/charCount";

describe("countCharacters", () => {
  test("ASCII and Japanese count one per character", () => {
    expect(countCharacters("hello")).toBe(5);
    expect(countCharacters("あいうえお")).toBe(5);
  });
  test("an emoji is one, even when it is several code points", () => {
    expect(countCharacters("😀")).toBe(1);
    expect(countCharacters("👨‍👩‍👧")).toBe(1);
    expect("👨‍👩‍👧".length).toBeGreaterThan(1); // control: by length it is not 1
  });
  test("a line break is one, CRLF too", () => {
    expect(countCharacters("a\nb")).toBe(3);
    expect(countCharacters("a\r\nb")).toBe(3);
  });
  test("empty is zero", () => {
    expect(countCharacters("")).toBe(0);
  });
});
