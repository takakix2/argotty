// Splits wheel input into one report per line (`wheelPerLine.ts`).
//
// The result must equal xterm.js `Viewport.getLinesScrolled`: for applications that do not take the mouse,
// xterm.js itself sends that many arrow keys, so a mismatch would make one notch move a different number of
// lines depending on the application's settings.

import { describe, expect, test } from "bun:test";
import { WheelLines } from "../../src/wheelPerLine";

const PIXEL = 0;
const LINE = 1;
const PAGE = 2;

describe("WheelLines", () => {
  test("a line-mode event is that many lines", () => {
    expect(new WheelLines().lines(3, LINE, 18, 24)).toBe(3);
    expect(new WheelLines().lines(-3, LINE, 18, 24)).toBe(-3);
  });

  test("page mode multiplies by the number of rows", () => {
    expect(new WheelLines().lines(1, PAGE, 18, 24)).toBe(24);
  });

  test("pixel mode divides by the row height", () => {
    expect(new WheelLines().lines(54, PIXEL, 18, 24)).toBe(3);
  });

  // Fine-grained scrolling arrives a few pixels at a time; dropping fractions would never move.
  test("the pixel remainder carries to the next event", () => {
    const w = new WheelLines();
    expect(w.lines(10, PIXEL, 18, 24)).toBe(0);
    expect(w.lines(10, PIXEL, 18, 24)).toBe(1); // 20/18
    expect(w.lines(16, PIXEL, 18, 24)).toBe(1); // 2 + 16 = 18/18
  });

  // Changing direction must neither lose a line to fractions nor move an extra one.
  test("the same rule upwards (signed)", () => {
    const w = new WheelLines();
    expect(w.lines(-10, PIXEL, 18, 24)).toBe(0);
    expect(w.lines(-10, PIXEL, 18, 24)).toBe(-1);
  });

  test("nothing is sent while the row height cannot be measured (0)", () => {
    expect(new WheelLines().lines(54, PIXEL, 0, 24)).toBe(0);
  });
});
