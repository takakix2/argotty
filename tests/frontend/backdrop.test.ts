// Text-behind animated backgrounds: presets (value sets), particle layout, and whether to show them. The drawing
// is CSS, so these tests look at numbers and conditions.
import { beforeEach, describe, expect, test } from "bun:test";
import {
  activeBackdrop,
  addBackdropPreset,
  addedBackdropPresets,
  BACKDROP_BASE,
  BACKDROP_BUILTIN,
  BACKDROP_FIRST,
  BACKDROPS,
  backdropSeed,
  backdropValuesOf,
  chosenBackdrop,
  clearAddedBackdropPresets,
  mergeBackdrop,
  particleLayout,
  removeBackdropPresetsOf,
} from "../../src/backdropRules";

beforeEach(() => clearAddedBackdropPresets());

const sakura = () => particleLayout(BACKDROP_BUILTIN.sakura, backdropSeed("sakura"));

describe("particles", () => {
  test("the same seed gives the same layout (it does not jump when the window is reopened)", () => {
    expect(particleLayout(BACKDROP_BUILTIN.sakura, 7)).toEqual(particleLayout(BACKDROP_BUILTIN.sakura, 7));
    expect(particleLayout(BACKDROP_BUILTIN.sakura, 7)).not.toEqual(particleLayout(BACKDROP_BUILTIN.sakura, 8));
  });

  test("sakura: few, slow and faint — it must not pull the eye from the text", () => {
    const petals = sakura();
    expect(petals).toHaveLength(14);
    for (const p of petals) {
      expect(p.duration).toBeGreaterThanOrEqual(14);
      expect(p.opacity).toBeLessThanOrEqual(0.55);
      expect(p.size).toBeLessThanOrEqual(13);
    }
  });

  test("sakura falls where it fell before it became a value set", () => {
    // the first and last petals, pinned to the expected layout
    const petals = sakura();
    expect(petals[0]).toEqual({
      x: 6.1491314288494845, size: 10.811384085565805, duration: 19.427282345481217, delay: -11.144317051451916,
      drift: 88.09591876342893, spin: -439.44795328192413, opacity: 0.3984738391707652,
    });
    expect(petals[13].x).toBe(95.04708235617727);
    expect(petals[13].spin).toBe(-209.1282428149134);
  });

  test("already falling when the layer appears (negative delays within one fall)", () => {
    for (const p of sakura()) {
      expect(p.delay).toBeLessThanOrEqual(0);
      expect(-p.delay).toBeLessThanOrEqual(p.duration);
    }
  });

  test("spread across the width, not bunched", () => {
    const xs = sakura().map((p) => p.x);
    const slices = new Set(xs.map((x) => Math.floor((x / 100) * xs.length)));
    expect(slices.size).toBe(xs.length);
  });

  test("a plugin's backdrop gets a seed from its name, the same every time", () => {
    expect(backdropSeed("snow")).toBe(backdropSeed("snow"));
    expect(backdropSeed("snow")).not.toBe(backdropSeed("rain"));
  });
});

describe("values from a plugin", () => {
  test("fields are held to their ranges; a reversed pair is turned round; a single number is a pair", () => {
    const v = mergeBackdrop(BACKDROP_BASE, {
      shape: "streak",
      color: "#ABCDEF",
      count: 500,
      size: [50, -3],
      duration: 2,
      opacity: [0.2, 1],
      drift: [-999, 999],
    });
    expect(v.shape).toBe("streak");
    expect(v.color).toBe("#abcdef");
    expect(v.count).toBe(60);
    expect(v.size).toEqual([1, 40]);
    expect(v.duration).toEqual([2, 2]);
    expect(v.opacity).toEqual([0.2, 0.8]);
    expect(v.drift).toEqual([-300, 300]);
  });

  test("fields of the wrong form are ignored, and nothing outside the fields reaches CSS", () => {
    const v = mergeBackdrop(BACKDROP_BASE, { shape: "star", color: "red; background: url(x)", count: "9", size: [1], spin: [NaN, 3] });
    expect(v).toEqual(BACKDROP_BASE);
    expect(mergeBackdrop(BACKDROP_BASE, null)).toEqual(BACKDROP_BASE);
  });

  test("merging does not share arrays with the base (a plugin cannot change the base afterwards)", () => {
    const v = mergeBackdrop(BACKDROP_BASE, {});
    v.size[0] = 99;
    expect(BACKDROP_BASE.size[0]).toBe(3);
  });
});

describe("presets added by plugins", () => {
  test("added, listed, looked up, and removed with the plugin", () => {
    expect(addBackdropPreset("snow", { shape: "dot" }, "Snow", "snow")).toBe(true);
    expect(addedBackdropPresets()).toEqual([{ name: "snow", label: "Snow" }]);
    expect(backdropValuesOf("snow")?.shape).toBe("dot");
    removeBackdropPresetsOf("snow");
    expect(backdropValuesOf("snow")).toBeNull();
  });

  test("a built-in name, a bad name, or another plugin's name is refused", () => {
    expect(addBackdropPreset("sakura", {}, "x", "p")).toBe(false);
    expect(addBackdropPreset("Snow!", {}, "x", "p")).toBe(false);
    expect(addBackdropPreset("snow", {}, "x", "a")).toBe(true);
    expect(addBackdropPreset("snow", {}, "x", "b")).toBe(false);
    removeBackdropPresetsOf("b");
    expect(backdropValuesOf("snow")).not.toBeNull();
  });
});

describe("which backdrop is shown", () => {
  test("a built-in name, an added one, and nothing for none or an unknown one", () => {
    expect(activeBackdrop("sakura", false)).toBe("sakura");
    for (const v of ["", "snow", undefined, null, 1]) expect(activeBackdrop(v, false)).toBeNull();
    addBackdropPreset("snow", {}, "Snow", "snow");
    expect(activeBackdrop("snow", false)).toBe("snow");
  });

  test("the switch decides; the choice is kept while it is off, and an empty choice means the first", () => {
    expect(chosenBackdrop({ backdropEnabled: false, backdrop: "sakura" })).toBe("");
    expect(chosenBackdrop({ backdropEnabled: true, backdrop: "sakura" })).toBe("sakura");
    expect(chosenBackdrop({ backdropEnabled: true, backdrop: "" })).toBe(BACKDROP_FIRST);
  });

  test("nothing moves when the system asks for less motion", () => {
    for (const name of BACKDROPS) expect(activeBackdrop(name, true)).toBeNull();
  });

  test("every built-in backdrop has a name in both dictionaries", async () => {
    const { default: ja } = await import("../../src/locales/ja.json");
    const { default: en } = await import("../../src/locales/en.json");
    for (const name of ["enabled", ...BACKDROPS]) {
      expect((ja as Record<string, string>)[`settings.backdrop.${name}`]).toBeTruthy();
      expect((en as Record<string, string>)[`settings.backdrop.${name}`]).toBeTruthy();
    }
  });
});
