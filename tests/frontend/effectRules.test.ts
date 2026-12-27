import { beforeEach, describe, expect, test } from "bun:test";
import {
  activeEffect,
  EFFECT_FIRST,
  addEffectPreset,
  addedEffectPresets,
  applyEffect,
  applyEffectPulse,
  clearAddedEffectPresets,
  mergeEffect,
  missingEffect,
  missingEffectReason,
  EFFECT_BUILTIN,
  EFFECT_NONE,
  effectValuesOf,
  tintMatrix,
  tintFilterSteps,
  filterCss,
  applyFilterSteps,
  type EffectRoot,
} from "../../src/effectRules";

function fakeRoot(): EffectRoot & { vars: Map<string, string> } {
  const vars = new Map<string, string>();
  return {
    vars,
    dataset: {} as DOMStringMap,
    style: { setProperty: (n, v) => void vars.set(n, v), removeProperty: (n) => void vars.delete(n) },
  };
}

beforeEach(() => clearAddedEffectPresets());

/** The CRT's values (docs/effects/crt.toml) without its colour — what these tests draw. */
const CRT = { scanline: 0.25, mask: 0.16, vignette: 0.18 };

describe("presets", () => {
  test("the built-in ones are known, anything else is not", () => {
    expect(effectValuesOf("scanlines")).toEqual(EFFECT_BUILTIN.scanlines);
    for (const v of ["", "CRT", "flicker", undefined, null, 1]) expect(effectValuesOf(v)).toBeNull();
  });
  test("the built-in ones are the simple ones: scanlines, and colour alone", () => {
    expect(Object.keys(EFFECT_BUILTIN)).toEqual(["scanlines", "phosphor-green", "phosphor-amber"]);
    expect(EFFECT_BUILTIN.scanlines.tint).toBe(0);
    // CRT is a file or a plugin (docs/effects/crt.toml), which adds it under the same name
    expect(effectValuesOf("crt")).toBeNull();
    expect(addEffectPreset("crt", CRT, "CRT")).toBe(true);
  });
  test("a plugin can add one, and a missing field draws nothing", () => {
    expect(addEffectPreset("green", { scanline: 0.4, mask: 0.2 }, "Green")).toBe(true);
    expect(effectValuesOf("green")).toEqual({ ...EFFECT_NONE, scanline: 0.4, mask: 0.2 });
    expect(addedEffectPresets()).toEqual([{ name: "green", label: "Green" }]);
  });
  test("a name that is not a plain word, or a built-in name, is refused", () => {
    for (const bad of ["", "Green", "a b", "scanlines", "phosphor-green", "../x", "x".repeat(33)]) {
      expect(addEffectPreset(bad, { scanline: 1 })).toBe(false);
    }
    expect(addedEffectPresets()).toEqual([]);
  });
  test("numbers are held to their range, non-numbers are ignored", () => {
    expect(mergeEffect(EFFECT_NONE, { scanline: 9, mask: -1, scanlineSize: 0, maskSize: 999, vignette: "dark" })).toEqual({
      scanline: 1,
      scanlineSize: 1,
      mask: 0,
      maskSize: 24,
      vignette: 0,
      tint: 0,
      tintColor: EFFECT_NONE.tintColor,
    });
    expect(mergeEffect(EFFECT_NONE, { scanline: Number.NaN, extra: 1 })).toEqual(EFFECT_NONE);
    expect(mergeEffect(EFFECT_NONE, null)).toEqual(EFFECT_NONE);
  });
  test("a colour is taken only as #rrggbb (nothing else reaches the page)", () => {
    expect(mergeEffect(EFFECT_NONE, { tint: 2, tintColor: "#FFB000" })).toMatchObject({ tint: 1, tintColor: "#ffb000" });
    for (const bad of ["red", "#fff", "#ffb0000", "url(x)", "#ffb00g", 0xffb000, null]) {
      expect(mergeEffect(EFFECT_NONE, { tintColor: bad }).tintColor).toBe(EFFECT_NONE.tintColor);
    }
  });
});

// Monochrome phosphor (`tint`): a matrix that takes the luminance and paints the colour with it.
describe("tint matrix", () => {
  const rows = (m: string) => m.split("  ").map((r) => r.split(" ").map(Number));
  /** Applies the matrix to one colour (0 to 1). */
  const apply = (m: string, [r, g, b]: number[]) => rows(m).slice(0, 3).map((row) => row[0] * r + row[1] * g + row[2] * b + row[4]);

  test("no tint, no filter", () => {
    expect(tintMatrix({ tint: 0, tintColor: "#33ff66" })).toBeNull();
    expect(tintMatrix({ tint: Number.NaN, tintColor: "#33ff66" })).toBeNull();
  });
  test("full tint: white becomes the colour, black stays black, any colour becomes a shade of it", () => {
    const m = tintMatrix({ tint: 1, tintColor: "#ffb000" })!;
    const amber = [1, 0xb0 / 255, 0];
    apply(m, [1, 1, 1]).forEach((v, i) => expect(v).toBeCloseTo(amber[i], 3));
    expect(apply(m, [0, 0, 0])).toEqual([0, 0, 0]);
    const red = apply(m, [1, 0, 0]); // red's luminance (0.2126) times amber
    red.forEach((v, i) => expect(v).toBeCloseTo(0.2126 * amber[i], 3));
  });
  test("alpha is left alone (a transparent terminal over a background image stays transparent)", () => {
    expect(rows(tintMatrix({ tint: 1, tintColor: "#33ff66" })!)[3]).toEqual([0, 0, 0, 1, 0]);
  });
  test("half tint is halfway to the identity", () => {
    const m = tintMatrix({ tint: 0.5, tintColor: "#ffffff" })!;
    // white stays white at any strength when the colour is white
    apply(m, [1, 1, 1]).forEach((v) => expect(v).toBeCloseTo(1, 3));
    expect(apply(m, [1, 0, 0])[0]).toBeCloseTo(0.5 + 0.5 * 0.2126, 3);
  });
  test("the phosphor presets are colour only — no scanlines", () => {
    for (const name of ["phosphor-green", "phosphor-amber"]) {
      expect(EFFECT_BUILTIN[name].tint).toBe(1);
      expect(EFFECT_BUILTIN[name].scanline).toBe(0);
      expect(EFFECT_BUILTIN[name].mask).toBe(0);
    }
  });
  test("applying a tinted preset sets the filter, and turning off removes it", () => {
    const calls: Array<string | null> = [];
    const root = { ...fakeRoot(), setTint: (m: string | null) => void calls.push(m) };
    applyEffect("phosphor-green", root);
    applyEffect("scanlines", root);
    applyEffect("", root);
    expect(calls[0]).toBe(filterCss(tintFilterSteps(EFFECT_BUILTIN["phosphor-green"])!));
    expect(calls[0]).not.toContain("url(");
    expect(calls.slice(1)).toEqual([null, null]);
  });
});

// The chain of built-in CSS filters (WebKitGTK does not apply SVG filters to composited layers): close to
// `tintMatrix`.
describe("tint as built-in CSS filters", () => {
  const target = (m: string, x: number[]) =>
    m.split("  ").slice(0, 3).map((r) => {
      const row = r.split(" ").map(Number);
      return Math.min(1, Math.max(0, row[0] * x[0] + row[1] * x[1] + row[2] * x[2]));
    });
  const probes: number[][] = [];
  for (const r of [0, 0.3, 0.6, 1]) for (const g of [0, 0.3, 0.6, 1]) for (const b of [0, 0.5, 1]) probes.push([r, g, b]);

  const cases = [
    // full tint (the built-ins and the CRT plugin) is reproduced to within a level of 255
    { tint: 1, tintColor: "#33ff66", within: 1.5 / 255 },
    { tint: 1, tintColor: "#ffb000", within: 1.5 / 255 },
    { tint: 1, tintColor: "#66ccff", within: 1.5 / 255 },
    // below 1 the chain cannot mix the picture with its original: an approximation (documented in PLUGINS.md)
    { tint: 0.85, tintColor: "#33ff66", within: 0.2 },
    { tint: 0.5, tintColor: "#ff3366", within: 0.2 },
  ];
  for (const { within, ...values } of cases) {
    test(`${values.tintColor} at ${values.tint}: close to the matrix, the same whether each step clamps or not`, () => {
      const steps = tintFilterSteps(values)!;
      const m = tintMatrix(values)!;
      let worst = 0;
      for (const x of probes) {
        const want = target(m, x);
        for (const clampEach of [true, false]) {
          const got = applyFilterSteps(steps, x, clampEach);
          for (let i = 0; i < 3; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]));
        }
      }
      expect(worst).toBeLessThan(within);
    });
  }
  test("no tint, no filter; the same colour gives the same filter", () => {
    expect(tintFilterSteps({ tint: 0, tintColor: "#33ff66" })).toBeNull();
    expect(filterCss(tintFilterSteps({ tint: 1, tintColor: "#33ff66" })!)).toBe(
      filterCss(tintFilterSteps({ tint: 1, tintColor: "#33ff66" })!),
    );
  });
});

describe("applyEffect", () => {
  test("a preset sets the attribute and the five values; off removes them all", () => {
    const root = fakeRoot();
    addEffectPreset("crt", CRT);
    applyEffect("crt", root);
    expect(root.dataset.effect).toBe("crt");
    expect(root.vars.get("--crt-scanline-opacity")).toBe("0.25");
    expect(root.vars.get("--crt-scanline-size")).toBe("2px");
    expect(root.vars.get("--crt-mask-opacity")).toBe("0.16");
    expect(root.vars.size).toBe(5);
    applyEffect("", root);
    expect("effect" in root.dataset).toBe(false);
    expect(root.vars.size).toBe(0);
  });
  test("a name nobody registered draws nothing (its plugin is not running)", () => {
    const root = fakeRoot();
    applyEffect("crt", root);
    applyEffect("green", root);
    expect("effect" in root.dataset).toBe(false);
    expect(root.vars.size).toBe(0);
  });
  test("a pulse lays values over the current preset, and over nothing when off", () => {
    const root = fakeRoot();
    addEffectPreset("crt", CRT);
    applyEffectPulse("crt", { scanline: 0.8 }, root);
    expect(root.vars.get("--crt-scanline-opacity")).toBe("0.8");
    expect(root.vars.get("--crt-mask-opacity")).toBe("0.16");
    applyEffectPulse("", { scanline: 0.8 }, root);
    expect(root.dataset.effect).toBe("pulse");
    expect(root.vars.get("--crt-mask-opacity")).toBe("0");
  });
});

describe("activeEffect", () => {
  test("off draws nothing, whatever look is remembered", () => {
    expect(activeEffect({ effectEnabled: false, effect: "crt" })).toBe("");
  });
  test("on uses the remembered look, and the first look when none was chosen yet", () => {
    expect(activeEffect({ effectEnabled: true, effect: "crt" })).toBe("crt");
    expect(activeEffect({ effectEnabled: true, effect: "" })).toBe(EFFECT_FIRST);
    expect(effectValuesOf(EFFECT_FIRST)).not.toBeNull();
  });
});

test("every built-in effect has a name in both dictionaries", async () => {
  const { default: ja } = await import("../../src/locales/ja.json");
  const { default: en } = await import("../../src/locales/en.json");
  for (const name of Object.keys(EFFECT_BUILTIN)) {
    expect((ja as Record<string, string>)[`settings.effect.${name}`]).toBeTruthy();
    expect((en as Record<string, string>)[`settings.effect.${name}`]).toBeTruthy();
  }
});

describe("missingEffect: a chosen effect this machine does not have", () => {
  const on = (effect: string) => ({ effectEnabled: true, effect });

  test("a plugin's effect that no running plugin provides is missing", () => {
    expect(missingEffect(on("crt"), [])).toBe("crt");
    expect(missingEffect(on("crt"), ["bell-glow"])).toBe("crt");
  });

  test("built-in effects and effects a running plugin provides are not missing", () => {
    for (const name of Object.keys(EFFECT_BUILTIN)) expect(missingEffect(on(name), [])).toBeNull();
    expect(missingEffect(on("crt"), ["crt"])).toBeNull();
  });

  test("nothing is missing while the switch is off or nothing has been chosen", () => {
    expect(missingEffect({ effectEnabled: false, effect: "crt" }, [])).toBeNull();
    expect(missingEffect(on(""), [])).toBeNull();
  });
});

describe("missingEffectReason: why a chosen effect is not here", () => {
  const s = (pluginsEnabled = true) => ({ effectEnabled: true, effect: "crt", pluginsEnabled });
  const p = (name: string, on = true, broken = false) => ({ name, on, broken });

  test("with every plugin switched off, a non-built-in effect can only be off", () => {
    expect(missingEffectReason(s(false), [], [])).toEqual({ name: "crt", reason: "off" });
    expect(missingEffectReason(s(false), [], [p("crt")])?.reason).toBe("off");
  });

  test("a plugin of the same name that is off, or not running", () => {
    expect(missingEffectReason(s(), [], [p("crt", false)])?.reason).toBe("off");
    expect(missingEffectReason(s(), [], [p("crt", true, true)])?.reason).toBe("broken");
    // The switch of an unreadable plugin cannot be pressed, so even when disabled it does not say "enable it
    // to use".
    expect(missingEffectReason(s(), [], [p("crt", false, true)])?.reason).toBe("broken");
  });

  test("everything in the folder runs and none adds it: not on this computer", () => {
    expect(missingEffectReason(s(), [], [])?.reason).toBe("absent");
    expect(missingEffectReason(s(), ["bell"], [p("bell-glitch"), p("crt")])?.reason).toBe("absent");
  });

  test("another plugin is off: it may be that one's, so it does not guess", () => {
    expect(missingEffectReason(s(), [], [p("bell-glitch", false)])?.reason).toBe("unknown");
    expect(missingEffectReason(s(), [], [p("glow", true, true)])?.reason).toBe("unknown");
  });

  test("nothing is missing when the effect is here", () => {
    expect(missingEffectReason(s(), ["crt"], [p("crt", false)])).toBeNull();
  });
});

describe("preset labels: one string, or one per language", () => {
  test("a string is shown in every language; a map is looked up by language, then English, then the name", async () => {
    const { presetLabel, labelIn } = await import("../../src/effectRules");
    const plain = presetLabel("CRT (ブラウン管)", "crt");
    expect(labelIn(plain, "ja")).toBe("CRT (ブラウン管)");
    expect(labelIn(plain, "en")).toBe("CRT (ブラウン管)");
    const both = presetLabel({ en: "Rain", ja: "雨" }, "rain");
    expect(labelIn(both, "ja")).toBe("雨");
    expect(labelIn(both, "en")).toBe("Rain");
    expect(labelIn(both, "fr")).toBe("Rain");
    expect(labelIn(presetLabel({ ja: "雨" }, "rain"), "en")).toBe("rain");
  });

  test("entries of the wrong form are dropped; nothing usable means the name", async () => {
    const { presetLabel } = await import("../../src/effectRules");
    expect(presetLabel({ en: "", "not a lang": "x", ja: 3, de: "Regen" }, "rain")).toEqual({ label: "rain", labels: { de: "Regen" } });
    expect(presetLabel(undefined, "rain")).toEqual({ label: "rain", labels: {} });
    expect(presetLabel(["Rain"], "rain")).toEqual({ label: "rain", labels: {} });
    expect(presetLabel("", "rain")).toEqual({ label: "rain", labels: {} });
  });
});
