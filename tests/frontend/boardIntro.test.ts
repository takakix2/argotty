import { describe, expect, test, mock } from "bun:test";

mock.module("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("0.0.0") }));
const { INTRO_KEYS, introTips, tipFor } = await import("../../src/boardIntro");
const { shortcutKeyMap } = await import("../../src/shortcutsHelp");
const en = (await import("../../src/locales/en.json")).default as Record<string, string>;
const ja = (await import("../../src/locales/ja.json")).default as Record<string, string>;

describe("board intro (vim's :intro)", () => {
  test("the space tip shows only when the space is on", () => {
    expect(introTips(true)).toContain("board.intro.tip.space");
    expect(introTips(false)).not.toContain("board.intro.tip.space");
  });

  test("tips go round one per launch, and a broken counter still gives one", () => {
    const tips = introTips(true);
    const seen = new Set(tips.map((_, n) => tipFor(n, tips)));
    expect(seen.size).toBe(tips.length);
    expect(tipFor(tips.length, tips)).toBe(tips[0]);
    expect(tipFor(Number.NaN, tips)).toBe(tips[0]);
    expect(tips).toContain(tipFor(-3, tips));
  });

  test("every key the intro lists is a row of Settings → Help on both OSes", () => {
    for (const mac of [true, false]) {
      const map = shortcutKeyMap(mac);
      for (const k of INTRO_KEYS) expect(map[k.id]).toBeTruthy();
      expect(map.splitD).toBeTruthy();
      expect(map.fontZoom).toBeTruthy();
    }
  });

  test("the zoom tip has the place for the keys in both languages", () => {
    expect(en["board.intro.tip.zoom"]).toContain("{zoom}");
    expect(ja["board.intro.tip.zoom"]).toContain("{zoom}");
  });
});
