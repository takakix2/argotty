import { describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";

// i18n reads localStorage on load (bun test has none). Mocked so this file also passes when run alone.
mock.module("../../src/i18n", () => ({ i18n: { t: (k: string) => k, getActiveLanguage: () => "en" } }));
mock.module("@tauri-apps/api/core", () => tauriCoreMock());

const { handoffView, TAKEN_SHOWN_SECS } = await import("../../src/boardHandoff");

describe("handoffView", () => {
  const now = 1_000_000;
  test("nothing when there is no state", () => {
    expect(handoffView(null, now)).toEqual({ kind: "none" });
    expect(handoffView({ asking: null, pasted: false, takenAt: null }, now)).toEqual({ kind: "none" });
  });
  test("an ask shows the box, even over an old receipt", () => {
    expect(handoffView({ asking: "token", pasted: false, takenAt: now - 5 }, now)).toEqual({ kind: "ask", label: "token" });
  });
  test("pasted but not taken waits", () => {
    expect(handoffView({ asking: null, pasted: true, takenAt: null }, now)).toEqual({ kind: "pasted" });
  });
  test("a receipt shows briefly, then goes", () => {
    expect(handoffView({ asking: null, pasted: false, takenAt: now - 5 }, now)).toEqual({ kind: "taken", at: now - 5 });
    expect(handoffView({ asking: null, pasted: false, takenAt: now - TAKEN_SHOWN_SECS }, now)).toEqual({ kind: "none" });
    expect(handoffView({ asking: null, pasted: false, takenAt: now + 60 }, now)).toEqual({ kind: "none" }); // a clock in the future
  });
});
