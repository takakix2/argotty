// Color schemes in `~/.argo/themes/` (Ghostty theme file format, `userThemes.ts`).
//
// Why: users can add schemes beyond the built-in presets by dropping Ghostty themes in as they are.

import { describe, expect, test } from "bun:test";
import type { ITheme } from "@xterm/xterm";
import { USER_THEME_PREFIX, parseGhosttyTheme, registerUserThemes } from "../../src/userThemes";

// The form Ghostty ships (excerpt; values with and without `#` mixed).
const DRACULA = `# Dracula
palette = 0=#21222c
palette = 1=#ff5555
palette = 15=#ffffff
background = 282a36
foreground = f8f8f2
cursor-color = #f8f8f2
cursor-text = 282a36
selection-background = 44475a
selection-foreground = ffffff
font-family = ignored
`;

describe("parseGhosttyTheme", () => {
  test("reads the palette and the named colours, with or without #", () => {
    const t = parseGhosttyTheme(DRACULA);
    expect(t?.bg).toBe("#282A36");
    expect(t?.terminal).toMatchObject({
      background: "#282A36",
      foreground: "#F8F8F2",
      cursor: "#F8F8F2",
      cursorAccent: "#282A36",
      selectionBackground: "#44475A",
      selectionForeground: "#FFFFFF",
      black: "#21222C",
      red: "#FF5555",
      brightWhite: "#FFFFFF",
    });
  });
  test("short #rgb is widened", () => {
    expect(parseGhosttyTheme("background = #000\nforeground = fff")?.terminal.foreground).toBe("#FFFFFF");
  });
  test("bad values and unknown keys are skipped, not guessed", () => {
    const t = parseGhosttyTheme("background = 000000\nforeground = ffffff\npalette = 16=#123456\npalette = 2=nope\ncursor-color = red");
    expect(t?.terminal).toEqual({ background: "#000000", foreground: "#FFFFFF" });
  });
  test("without a background and a foreground it is not a theme", () => {
    expect(parseGhosttyTheme("palette = 0=#000000")).toBeNull();
    expect(parseGhosttyTheme("")).toBeNull();
  });
});

describe("registerUserThemes", () => {
  test("adds under user:<name>, skips what is not a theme, never replaces a preset", () => {
    const themes: Record<string, { terminal: ITheme; bg: string }> = { lethe: { terminal: {}, bg: "#14161C" } };
    const added = registerUserThemes(
      [
        { name: "Dracula", text: DRACULA },
        { name: "lethe", text: "background = 111111\nforeground = eeeeee" },
        { name: "broken", text: "hello" },
      ],
      themes,
    );
    expect(added).toEqual([`${USER_THEME_PREFIX}Dracula`, `${USER_THEME_PREFIX}lethe`]);
    expect(themes.lethe.bg).toBe("#14161C"); // presets are not overwritten
    expect(themes[`${USER_THEME_PREFIX}broken`]).toBeUndefined();
  });
});
