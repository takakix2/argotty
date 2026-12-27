// Effect files (`$ARGOTTY_SPACE/argotty/effects/`). The samples in docs/effects/ are what people copy from, so
// they are loaded here the way the app loads them.
import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { registerPresetFiles, type PresetFile } from "../../src/presetFiles";
import { addEffectPreset, clearAddedEffectPresets, effectValuesOf, fileEffectPresets } from "../../src/effectRules";
import { backdropValuesOf, fileBackdropPresets, sceneOf } from "../../src/backdropRules";

const SAMPLES = join(import.meta.dir, "../../docs/effects");
const samples = (): PresetFile[] =>
  readdirSync(SAMPLES).map((file) => ({
    name: file.replace(/\.toml$/, ""),
    data: Bun.TOML.parse(readFileSync(join(SAMPLES, file), "utf8")) as Record<string, unknown>,
  }));

afterEach(() => {
  registerPresetFiles([]);
  clearAddedEffectPresets();
});

describe("effect files", () => {
  test("the samples are loaded with the values they write", () => {
    registerPresetFiles(samples());
    expect(fileEffectPresets()).toEqual([{ name: "crt", label: "CRT", labels: { en: "CRT", ja: "ブラウン管" } }]);
    expect(effectValuesOf("crt")).toMatchObject({ scanline: 0.25, mask: 0.16, vignette: 0.18, tint: 0 });
    expect(fileBackdropPresets().map((p) => p.name).sort()).toEqual(["blossom-canopy", "rain", "snow", "snowy-woods"]);
    expect(backdropValuesOf("snow")).toMatchObject({ shape: "dot", count: 36, drift: [-40, 40] });
    expect(backdropValuesOf("rain")).toMatchObject({ shape: "streak", count: 48 });
  });
  test("a scene brings its picture and dimming; other backdrops bring none", () => {
    registerPresetFiles(samples());
    expect(sceneOf("snowy-woods")).toEqual({ image: "snow-branches.jpg", dim: 0.78 });
    for (const name of ["snow", "sakura", "crt", "gone", ""]) expect(sceneOf(name)).toBeNull();
    registerPresetFiles([
      { name: "bright", data: { type: "backdrop", dim: 7 } },
      { name: "odd", data: { type: "backdrop", image: 3, dim: "dark" } },
    ]);
    expect(sceneOf("bright")).toEqual({ dim: 1 });
    expect(sceneOf("odd")).toBeNull();
    expect(sceneOf("snowy-woods")).toBeNull();
  });
  test("the pictures the sample scenes name are ones Argotty ships", () => {
    const shipped = readdirSync(join(import.meta.dir, "../../src-tauri/backgrounds"));
    const named = samples().map((s) => s.data.image).filter((i) => i !== undefined);
    expect(named).toHaveLength(2);
    for (const image of named) expect(shipped).toContain(image as string);
  });
  test("a removed file is gone, and a file wins over a plugin of the same name", () => {
    addEffectPreset("crt", { scanline: 0.9 }, "plugin", "crt");
    registerPresetFiles(samples());
    expect(effectValuesOf("crt")?.scanline).toBe(0.25);
    registerPresetFiles([]);
    expect(effectValuesOf("crt")?.scanline).toBe(0.9);
    expect(fileBackdropPresets()).toEqual([]);
  });
  test("built-in names, bad names and unknown types are left out; values are held to their ranges", () => {
    registerPresetFiles([
      { name: "scanlines", data: { type: "effect", scanline: 1 } },
      { name: "Bad Name", data: { type: "effect" } },
      { name: "what", data: { type: "css" } },
      { name: "loud", data: { type: "effect", scanline: 9, tintColor: "url(x)" } },
      { name: "sakura", data: { type: "backdrop" } },
    ]);
    expect(fileEffectPresets().map((p) => p.name)).toEqual(["loud"]);
    expect(effectValuesOf("loud")).toMatchObject({ scanline: 1, tintColor: "#33ff66" });
    expect(effectValuesOf("scanlines")?.scanline).toBe(0.25);
    expect(fileBackdropPresets()).toEqual([]);
  });
});
