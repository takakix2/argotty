// Regression test of the underlay color laid down when a window is created (`windowBackground.ts`).
//
// The color is written in several places (the stylesheets, `index.html`, Rust's `apply_webview_background`,
// `windowBackground.ts`). Changing only one makes a plate of the wrong color flash when the settings window
// opens, so pin them together.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { webviewBackground } from "../../src/windowBackground";
import { readStyles } from "./readStyles";

const root = join(import.meta.dir, "..", "..");
const lower = (s: string) => s.toLowerCase();

describe("webviewBackground", () => {
  test("light / dark as they are", () => {
    expect(webviewBackground("app", "light", false)).toBe("#f8fafc");
    expect(webviewBackground("app", "dark", true)).toBe("#0A0A0B");
    expect(webviewBackground("sheet", "light", false)).toBe("#ffffff");
    expect(webviewBackground("sheet", "dark", true)).toBe("#161920");
  });

  test("system follows the OS", () => {
    expect(webviewBackground("sheet", "system", true)).toBe("#ffffff");
    expect(webviewBackground("sheet", "system", false)).toBe("#161920");
  });

  test("unset or unknown values give the default theme (dark)", () => {
    expect(webviewBackground("sheet", undefined, true)).toBe("#161920");
    expect(webviewBackground("sheet", "", true)).toBe("#161920");
    expect(webviewBackground("sheet", "sepia", true)).toBe("#161920");
  });
});

describe("the ground colour matches styles.css and Rust", () => {
  const css = readStyles();

  test("--bg-app (first = dark, light is there too)", () => {
    const values = [...css.matchAll(/--bg-app:\s*(#[0-9a-fA-F]{6})/g)].map((m) => lower(m[1]));
    expect(values[0]).toBe(lower(webviewBackground("app", "dark", false)));
    expect(values).toContain(lower(webviewBackground("app", "light", false)));
  });

  test("--bg-sheet-rgb (first = dark, light is there too)", () => {
    const toHex = (r: string, g: string, b: string) =>
      "#" + [r, g, b].map((v) => Number(v).toString(16).padStart(2, "0")).join("");
    const values = [...css.matchAll(/--bg-sheet-rgb:\s*(\d+),\s*(\d+),\s*(\d+)/g)].map((m) => toHex(m[1], m[2], m[3]));
    expect(values[0]).toBe(lower(webviewBackground("sheet", "dark", false)));
    expect(values).toContain(lower(webviewBackground("sheet", "light", false)));
  });

  test("the first paint of index.html (dark and light for app / sheet)", () => {
    const html = lower(readFileSync(join(root, "index.html"), "utf8"));
    for (const surface of ["app", "sheet"] as const) {
      for (const theme of ["dark", "light"]) {
        expect(html).toContain(lower(webviewBackground(surface, theme, false)));
      }
    }
  });

  test("Rust's apply_webview_background (main window = app)", () => {
    const rs = readFileSync(join(root, "src-tauri/src/config.rs"), "utf8");
    const rgb = (name: string) => {
      const m = rs.match(new RegExp(`const ${name}: tauri::window::Color = tauri::window::Color\\(0x(..), 0x(..), 0x(..)`));
      expect(m).not.toBeNull();
      return `#${m![1]}${m![2]}${m![3]}`.toLowerCase();
    };
    expect(rgb("DARK")).toBe(lower(webviewBackground("app", "dark", false)));
    expect(rgb("LIGHT")).toBe(lower(webviewBackground("app", "light", false)));
  });
});
