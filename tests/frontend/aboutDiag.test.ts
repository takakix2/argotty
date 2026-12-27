// Regression tests for the About diagnostics (`aboutDiag.ts`).
//
// Users copy this block into bug reports and developers see only the text, so a wrong name makes the
// report claim to be a different product (such as a companion CLI).

import { describe, expect, test } from "bun:test";
import { aboutDiagLines, engineFromUserAgent } from "../../src/aboutDiag";

// macOS WKWebView form (the OS version is frozen at 10_15_7, so it cannot be read from here).
const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
// Windows WebView2 form.
const WIN_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.2903.86 Safari/537.36 Edg/131.0.2903.86";

const base = {
  version: "0.2.6",
  os: "macOS 27.0.1",
  built: "2026-11-12 00:00 UTC",
  renderer: "renderer: webgl",
  betaExpires: null,
  userAgent: MAC_UA,
};

describe("aboutDiagLines", () => {
  test("the first line is only the app name and version, not the neighbouring CLI (berth)", () => {
    const { shown, copied } = aboutDiagLines(base);
    expect(shown[0]).toBe("argotty 0.2.6");
    expect(copied[0]).toBe(shown[0]);
    expect([...shown, ...copied].some((l) => l.includes("berth"))).toBe(false);
  });

  test("the order on macOS", () => {
    expect(aboutDiagLines(base).shown).toEqual([
      "argotty 0.2.6",
      "os: macOS 27.0.1",
      "built: 2026-11-12 00:00 UTC",
      "renderer: webgl",
      "engine: AppleWebKit/605.1.15",
    ]);
  });

  // Short on screen, full when copied: only the last line differs.
  test("Copy includes the whole User-Agent", () => {
    const { shown, copied } = aboutDiagLines(base);
    expect(copied[copied.length - 1]).toBe(`ua: ${MAC_UA}`);
    expect(copied.slice(0, -1)).toEqual(shown.slice(0, -1));
  });

  // When the OS version cannot be read, say unknown (do not fill in a platform name).
  test("unknown when the OS version cannot be read (not filled with the platform name)", () => {
    const { shown } = aboutDiagLines({ ...base, os: null });
    expect(shown).toContain("os: unknown");
  });

  test("no renderer line in the settings window, which has no terminal", () => {
    const { shown } = aboutDiagLines({ ...base, renderer: null });
    expect(shown.some((l) => l.startsWith("renderer"))).toBe(false);
  });

  test("the beta expiry comes with its heading, before the engine", () => {
    const { shown } = aboutDiagLines({ ...base, betaExpires: "2026-12-01 (19 days left)" });
    expect(shown.slice(-2)).toEqual([
      "beta expires: 2026-12-01 (19 days left)",
      "engine: AppleWebKit/605.1.15",
    ]);
  });

  // Dropping the line for an unreadable UA would lose it from the screen, so show it whole.
  test("a UA whose engine cannot be read is shown whole on screen too", () => {
    const { shown } = aboutDiagLines({ ...base, userAgent: "SomethingElse/1.0" });
    expect(shown[shown.length - 1]).toBe("ua: SomethingElse/1.0");
  });
});

describe("engineFromUserAgent", () => {
  test("WebKit（macOS / Linux）", () => {
    expect(engineFromUserAgent(MAC_UA)).toBe("AppleWebKit/605.1.15");
  });

  test("on WebView2 (Windows) the Chrome version is the engine (AppleWebKit/537.36 is decoration)", () => {
    expect(engineFromUserAgent(WIN_UA)).toBe("Chrome/131.0.2903.86");
  });
});
