import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FONT_LICENSE_FILES, copyrightLines, fontNoticesIndex } from "../../src/fontNotices";

// Bundled font licenses: the generator only counts packages, so the fonts' licenses are added separately.
describe("font notices", () => {
  const read = (f: string) => readFileSync(new URL(`../../public/fonts/${f}`, import.meta.url), "utf8");
  const texts = Object.fromEntries(FONT_LICENSE_FILES.map((f) => [f, read(f)]));

  test("every bundled licence file is there and becomes a row", () => {
    const doc = fontNoticesIndex(texts);
    expect(doc.packages.map((p) => p.name)).toEqual(["Sarasa Term J (subset)", "Symbols Nerd Font Mono"]);
    expect(doc.licenses).toHaveLength(FONT_LICENSE_FILES.length);
    expect(doc.licenses.map((l) => l.text)).toEqual(FONT_LICENSE_FILES.map(read));
  });

  test("the copyright lines are shown (OFL and MIT ask for them)", () => {
    const doc = fontNoticesIndex(texts);
    expect(doc.packages[0].copyright[0]).toMatch(/^Copyright .*Renzhi Li/);
    expect(doc.packages[1].copyright).toEqual(["Copyright (c) 2014 Ryan L McIntyre"]);
    expect(copyrightLines("x\n  Portions Copyright (c) 2016 A\n")).toEqual(["Portions Copyright (c) 2016 A"]);
  });

  test("the icon-set licence table ships with the Nerd Font", () => {
    expect(texts["README-NerdFontsSymbols.md"]).toContain("CC BY 4.0");
    expect(texts["README-NerdFontsSymbols.md"]).toContain("Apache 2.0");
  });

  test("a file that could not be read leaves its row out, not an empty licence", () => {
    const doc = fontNoticesIndex({ "LICENSE-NerdFonts.txt": "MIT\nCopyright (c) 2014 R\n" });
    expect(doc.packages.map((p) => p.name)).toEqual(["Symbols Nerd Font Mono"]);
    expect(doc.licenses.every((l) => l.text.length > 0)).toBe(true);
  });
});
