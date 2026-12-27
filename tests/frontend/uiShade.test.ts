import { describe, expect, test } from "bun:test";
import { shadeOf, THEMES } from "../../src/themes";

// The light or dark shade of the UI follows the color scheme's background color (`applyUITheme`).
describe("shadeOf", () => {
  test("black and white", () => {
    expect(shadeOf("#000000")).toBe("dark");
    expect(shadeOf("#ffffff")).toBe("light");
  });

  test("spellings (3 digits, 8 digits, upper case, rgb())", () => {
    expect(shadeOf("#FFF")).toBe("light");
    expect(shadeOf("#1a1b26ff")).toBe("dark");
    expect(shadeOf("rgb(250, 250, 250)")).toBe("light");
    expect(shadeOf("rgba(20,22,28,0.9)")).toBe("dark");
  });

  // The boundary lies between gray levels 0x75 and 0x76 (relative luminance 0.179).
  test("both sides of the boundary", () => {
    expect(shadeOf("#757575")).toBe("dark");
    expect(shadeOf("#767676")).toBe("light");
    expect(shadeOf("#888888")).toBe("light");
  });

  test("null for what cannot be read (the caller falls back to dark)", () => {
    expect(shadeOf("")).toBeNull();
    expect(shadeOf("tomato")).toBeNull();
    expect(shadeOf("#12345")).toBeNull();
    expect(shadeOf("rgb(300, 0, 0)")).toBeNull();
  });

  // Every bundled scheme is readable: an unreadable background would silently make only that scheme dark.
  test("the ground colour of every bundled scheme can be read", () => {
    const unread = Object.entries(THEMES)
      .filter(([, t]) => shadeOf(t.terminal.background ?? t.bg) === null)
      .map(([name]) => name);
    expect(unread).toEqual([]);
  });

  test("there are both light and dark schemes (positive control)", () => {
    const shades = new Set(Object.values(THEMES).map((t) => shadeOf(t.terminal.background ?? t.bg)));
    expect(shades).toEqual(new Set(["light", "dark"]));
  });
});
