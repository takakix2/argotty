import { describe, expect, test } from "bun:test";
import { contrastRatio, luminanceOf, schemeChromeReadable, shadeOf } from "../../src/themes";

describe("contrast between a scheme's text and its ground", () => {
  test("black on white is 21:1, a colour on itself is 1:1", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#1d1f21", "#1d1f21")).toBeCloseTo(1, 5);
  });
  test("the order of the two colours does not matter", () => {
    expect(contrastRatio("#e2e8f0", "#0a0a0b")).toBeCloseTo(contrastRatio("#0a0a0b", "#e2e8f0")!, 10);
  });
  test("an unreadable colour gives null", () => {
    expect(contrastRatio("tomato", "#000")).toBeNull();
    expect(luminanceOf("")).toBeNull();
  });
  test("shadeOf still splits light from dark", () => {
    expect(shadeOf("#ffffff")).toBe("light");
    expect(shadeOf("#0a0a0b")).toBe("dark");
    expect(shadeOf("nope")).toBeNull();
  });
});

describe("whether the windows may be painted in the scheme's colours", () => {
  test("an ordinary dark or light scheme may", () => {
    expect(schemeChromeReadable("#e2e8f0", "#0a0a0b")).toBe(true);
    expect(schemeChromeReadable("#334155", "#f8fafc")).toBe(true);
  });
  // Some schemes would make the settings window unreadable; those fall back to the grey pair.
  test("a low-contrast scheme falls back to the grey pair", () => {
    expect(schemeChromeReadable("#555555", "#333333")).toBe(false);
  });
  test("a scheme whose colours cannot be read falls back too", () => {
    expect(schemeChromeReadable("", "#000000")).toBe(false);
  });
});

import { StampWatch } from "../../src/themeWatch";

describe("noticing that a theme file changed", () => {
  test("the first stamp is only remembered, later ones are compared", () => {
    const w = new StampWatch();
    expect(w.changed("a")).toBe(false);
    expect(w.changed("a")).toBe(false);
    expect(w.changed("b")).toBe(true);
    expect(w.changed("b")).toBe(false);
    expect(w.changed("")).toBe(true); // the whole folder is gone
  });
});

import { mixRgbTriple } from "../../src/themes";

describe("the sheet's ground mixed from the scheme", () => {
  test("4% of the text over the ground, as the board's card", () => {
    expect(mixRgbTriple("#ffffff", "#000000", 0.04)).toBe("10, 10, 10");
    expect(mixRgbTriple("#e2e8f0", "#0a0a0b", 0)).toBe("10, 10, 11");
  });
  test("an unreadable colour gives null", () => {
    expect(mixRgbTriple("x", "#000", 0.04)).toBeNull();
  });
});

import { applyLoadedConfig, currentSettings } from "../../src/themes";

describe("a chosen scheme whose file has not arrived yet", () => {
  // Scheme files arrive later through the space sync; renaming to the default would be saved and sent back to
  // other devices.
  test("your own scheme's name is kept", () => {
    applyLoadedConfig({ theme: "user:Not Here Yet" });
    expect(currentSettings.theme).toBe("user:Not Here Yet");
  });
  test("an unknown built-in name still falls back to the default", () => {
    applyLoadedConfig({ theme: "cyber" });
    expect(currentSettings.theme).toBe("lethe");
  });
});
