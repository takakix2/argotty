// The terminal's font stack (`fontStack.ts`).
//
// Putting Sarasa Term J before the chosen font would draw everything in Sarasa (it has Latin
// glyphs too), making the choice have no effect.

import { describe, expect, test } from "bun:test";
import { FONT_CHOICES, SARASA, fontLabel, terminalFontStack } from "../../src/fontStack";

const SARASA_ONLY = `"Symbols Nerd Font Mono", "${SARASA}", ui-monospace, monospace`; // Nerd Font symbols are private-use only (`styles/fonts.css`)

describe("terminalFontStack", () => {
  test("the chosen font comes first, Sarasa after it for Japanese", () => {
    expect(terminalFontStack("JetBrains Mono")).toBe(`"JetBrains Mono", ${SARASA_ONLY}`);
    expect(terminalFontStack("JetBrains Mono").indexOf("JetBrains")).toBeLessThan(
      terminalFontStack("JetBrains Mono").indexOf(SARASA),
    );
  });
  test("choosing Sarasa is Sarasa alone, as before", () => {
    expect(terminalFontStack(SARASA)).toBe(SARASA_ONLY);
  });
  test("the stacks the previous version wrote still read", () => {
    expect(terminalFontStack('"Sarasa Term J", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace')).toBe(
      SARASA_ONLY,
    );
    expect(terminalFontStack('"JetBrains Mono", monospace')).toBe(`"JetBrains Mono", ${SARASA_ONLY}`);
    expect(terminalFontStack('ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace')).toBe(
      `"SFMono-Regular", "SF Mono", "Menlo", "Consolas", ${SARASA_ONLY}`,
    );
  });
  test("empty or only generic names fall back to Sarasa", () => {
    expect(terminalFontStack("")).toBe(SARASA_ONLY);
    expect(terminalFontStack(undefined)).toBe(SARASA_ONLY);
    expect(terminalFontStack("monospace")).toBe(SARASA_ONLY);
  });
  test("a name that is not installed still has Sarasa behind it (a broken value seen in the field)", () => {
    expect(terminalFontStack("m")).toBe(`"m", ${SARASA_ONLY}`);
  });
  test("a quote in a typed name cannot break out of the stack", () => {
    expect(terminalFontStack('Evil", red')).not.toContain('"Evil"",');
  });
});

describe("fontLabel", () => {
  test("names the old preset stacks by the name the list showed", () => {
    expect(fontLabel('"Sarasa Term J", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace')).toBe(SARASA);
    expect(fontLabel('ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace')).toBe("SF Mono");
    expect(fontLabel('"Fira Code", monospace')).toBe("Fira Code");
  });
  test("a typed name is shown as typed", () => {
    expect(fontLabel("Cascadia Mono")).toBe("Cascadia Mono");
    expect(fontLabel("")).toBe(SARASA);
  });
  test("Sarasa is the first choice", () => {
    expect(FONT_CHOICES[0]).toBe(SARASA);
  });
});

// The bundled Nerd Font symbols: ahead of Sarasa however a font is chosen (limited to private-use
// by unicode-range in `styles/fonts.css`, so they do not affect Latin, Japanese or `❯`).
describe("Nerd Font symbols in every stack", () => {
  for (const v of ["", "Sarasa Term J", "JetBrains Mono", '"Fira Code", monospace', "Menlo, monospace"]) {
    test(JSON.stringify(v), () => {
      const stack = terminalFontStack(v);
      expect(stack).toContain('"Symbols Nerd Font Mono"');
      expect(stack.indexOf("Symbols Nerd Font Mono")).toBeLessThan(stack.indexOf("Sarasa Term J"));
    });
  }
});
