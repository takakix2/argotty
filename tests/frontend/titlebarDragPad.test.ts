import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readStyles } from "./readStyles";

// Where the frameless desktop window can be grabbed.
//
// With `decorations:false` the OS title bar is gone, so the grab areas are our own. There is no drag pad on
// PC (empty space at the left edge looks like tabs not aligned left); that works because other ways to grab
// exist. If someone removes one of them as unused, the window can no longer be grabbed on PC, with no
// exception and no log.

const ROOT = join(import.meta.dir, "..", "..");
const CSS = readStyles();
const WINDOW_CONTROLS = readFileSync(join(ROOT, "src", "windowControls.ts"), "utf8");
const TABS = readFileSync(join(ROOT, "src", "tabs.ts"), "utf8");

/** Reads one declaration from `<selector> { … }`. Takes the last match (a later override wins). */
function decl(selector: string, prop: string): string | undefined {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hits = [...CSS.matchAll(new RegExp(`${esc}\\s*\\{([^}]*)\\}`, "g"))]
    .map((m) => new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(m[1])?.[1].trim())
    .filter((v): v is string => Boolean(v));
  return hits.length ? hits[hits.length - 1] : undefined;
}

describe("drag handle of the frameless desktop window", () => {
  test("all three ways to drag the window work", () => {
    // 1. the bare area of the tab bar (Tauri attribute)
    expect(TABS).toContain('setAttribute("data-tauri-drag-region"');
    // 2. explicit wiring of the same area (backstop where the attribute has no effect)
    expect(WINDOW_CONTROLS).toContain("installTitlebarDrag");
    // 3. the settings sheet header (window can be moved with settings open)
    expect(WINDOW_CONTROLS).toContain("installSettingsHeaderDrag");
    // Not just the name: it must reach `startDragging`.
    const calls = [...WINDOW_CONTROLS.matchAll(/startDragging\(\)/g)].length;
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  test("no drag pad at the left edge on desktop", () => {
    // A pad there would be blank space drawing nothing, looking like tabs not aligned left.
    expect(WINDOW_CONTROLS).toContain("if (!isMac()) return;");
    expect(CSS).not.toContain("#titlebar-drag-pad.wc-pc");
  });

  test("the desktop tab bar reserves nothing on the left (only the chips on the right)", () => {
    const sel = ".platform-desktop:not(.platform-mac) #tab-bar";
    // Left is the plain padding (8px).
    expect(decl(sel, "padding-left")).toBeUndefined();
    // Right stays because the control chips really exist there.
    expect(decl(sel, "padding-right")).toMatch(/^\d+px$/);
  });

  test("the macOS reservation stays at the measured value", () => {
    // 78px is the measured width of the macOS traffic lights.
    expect(decl(".platform-desktop.platform-mac #tab-bar", "padding-left")).toBe("78px");
    expect(CSS).toContain("#titlebar-drag-pad.wc-mac");
  });
});
