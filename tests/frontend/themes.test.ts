import { afterEach, describe, expect, test } from "bun:test";
import {
  THEMES,
  applyLoadedConfig,
  currentSettings,
  getTermOptions,
  resolvedFontFamily,
  transparentBackground,
} from "../../src/themes";

const originalSettings = { ...currentSettings };

afterEach(() => {
  Object.assign(currentSettings, originalSettings);
});

describe("themes", () => {
  test("applies loaded config to terminal options", () => {
    applyLoadedConfig({
      theme: "light",
      fontSize: 18,
      cursorStyle: "bar",
      cursorBlink: false,
    });

    expect(getTermOptions()).toMatchObject({
      // Not the configured name itself but the stack: the chosen font first, Sarasa after (`fontStack.ts`).
      fontFamily: resolvedFontFamily(),
      fontSize: 18,
      cursorBlink: false,
      cursorStyle: "bar",
      theme: THEMES.light.terminal,
    });
  });

  test("only light asks for contrast, and stays measured against its own background when transparent", () => {
    applyLoadedConfig({ theme: "light" });
    expect(getTermOptions().minimumContrastRatio).toBe(4.5);
    expect(transparentBackground()).toBe("rgba(250,250,250,0)");
    for (const theme of ["lethe", "classic", "nord", "tokyonight"]) {
      applyLoadedConfig({ theme });
      expect(getTermOptions().minimumContrastRatio).toBe(1);
      expect(transparentBackground()).toBe("rgba(0,0,0,0)");
    }
  });

  test("falls back to the default theme when config names an unknown theme", () => {
    applyLoadedConfig({
      theme: "missing-theme",
    });

    // `toEqual` (value equality) on purpose: `getTermOptions` always returns a spread copy of `theme`
    // (transparency mode replaces only `background`, `themes.ts`), so `toBe` would always fail. What
    // is checked is that an unknown theme name falls back to the default.
    expect(getTermOptions().theme).toEqual(THEMES.lethe.terminal);
  });
});
