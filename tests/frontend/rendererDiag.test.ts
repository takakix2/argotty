// Regression tests for the diagnostics panel line saying what draws the terminal (`rendererDiag.ts`).
//
// This line may be the only answer there is about the renderer (from a user's bug report on a release build):
// if it is silently wrong, the fix goes to the wrong place.
//
// The worst failure is writing "canvas" for "unknown". A settings window with no terminal at all also yields
// `undefined`, so the first test checks that it becomes `null` (no line).

import { describe, expect, test } from "bun:test";
import { rendererDiagLine } from "../../src/rendererDiag";

describe("rendererDiagLine", () => {
  // Settings can also open in a separate window (`isSettingsView()`), which has no terminal.
  // Answering "canvas" there would state something that was never measured.
  test("no line at all without a terminal", () => {
    expect(rendererDiagLine(undefined)).toBeNull();
    expect(rendererDiagLine(undefined, 3)).toBeNull();
  });

  test("when on WebGL", () => {
    expect(rendererDiagLine("webgl")).toBe("renderer: webgl");
  });

  // The same `canvas` has two causes. "WebGL never loaded" (driver or WebView settings) and "loaded and then
  // dropped" (often memory pressure) are fixed in different places, so the wording must differ.
  test("a fallback to canvas says whether it never loaded or was dropped", () => {
    const unavailable = rendererDiagLine("unavailable");
    const lost = rendererDiagLine("lost");

    expect(unavailable).toBe("renderer: canvas (webgl unavailable)");
    expect(lost).toBe("renderer: canvas (webgl context lost)");
    expect(unavailable).not.toBe(lost);
  });

  // Without this the evidence of an intermittent problem is lost: the context is lost under memory pressure and
  // reattaches when the tab is revisited, so the report may well say `webgl` again.
  test("the number of drops stays even after recovery", () => {
    expect(rendererDiagLine("webgl", 2)).toBe("renderer: webgl (lost ×2 so far)");
  });

  // Control: with no loss there is no extra parenthesis (the default look stays clean).
  test("no number when it never dropped", () => {
    expect(rendererDiagLine("webgl", 0)).toBe("renderer: webgl");
    expect(rendererDiagLine("webgl")).toBe("renderer: webgl");
  });
});
