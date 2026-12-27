// The sample plugins in docs/plugins/ are what people (and their agents) copy from, so they are run here
// against the real entrance: a sample that no longer works is a wrong document.
import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_VERSION, startPlugin, type ArgottyApi } from "../../src/pluginApi";
import { clearPluginEventHandlers, emitPluginEvent, PLUGIN_EVENT_NAMES } from "../../src/pluginEvents";
import { clearAddedEffectPresets } from "../../src/effectRules";
import { clearAddedBackdropPresets } from "../../src/backdropRules";

const ROOT = join(import.meta.dir, "../..");
const SAMPLES = join(ROOT, "docs/plugins");

beforeEach(() => {
  clearAddedEffectPresets();
  clearAddedBackdropPresets();
  clearPluginEventHandlers();
});

describe("sample plugins", () => {
  test("every sample has a manifest for this API and a main.js with a default export", async () => {
    const names = readdirSync(SAMPLES, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(names.length).toBeGreaterThanOrEqual(1);
    for (const name of names) {
      const manifest = readFileSync(join(SAMPLES, name, "plugin.toml"), "utf8");
      expect(manifest).toContain(`api = ${API_VERSION}`);
      const mod = await import(join(SAMPLES, name, "main.js"));
      expect(typeof mod.default).toBe("function");
    }
  });
  test("bell-glitch asks for a pulse on a bell, and no longer after it is stopped", async () => {
    const mod = await import(join(SAMPLES, "bell-glitch", "main.js"));
    const pulses: unknown[] = [];
    const plugin = startPlugin(
      "bell-glitch",
      (api) => mod.default({ ...api, effect: { ...api.effect, pulse: (v: unknown, ms: number) => void pulses.push([v, ms]) } }),
      () => "",
    );
    emitPluginEvent("bell", { pane: "shell-1" });
    expect(pulses).toEqual([[{ scanline: 0.7, scanlineSize: 4, mask: 0.3 }, 200]]);
    plugin.stop();
    emitPluginEvent("bell", { pane: "shell-1" });
    expect(pulses.length).toBe(1);
  });
});

describe("docs/PLUGINS.md", () => {
  const doc = readFileSync(join(ROOT, "docs/PLUGINS.md"), "utf8");
  test("names every event the app can emit, and the API number", () => {
    for (const name of PLUGIN_EVENT_NAMES) expect(doc).toContain(`\`"${name}"\``);
    expect(doc).toContain(`(API ${API_VERSION})`);
    expect(doc).toContain(`api = ${API_VERSION}`);
  });
  test("names every member of the entrance", () => {
    let api: ArgottyApi | undefined;
    startPlugin("x", (a) => void (api = a), () => "").stop();
    expect(api).toBeDefined();
    for (const key of Object.keys(api!)) expect(doc).toContain(`argotty.${key}`);
    for (const key of Object.keys(api!.effect)) expect(doc).toContain(`argotty.effect.${key}`);
    for (const key of Object.keys(api!.backdrop)) expect(doc).toContain(`argotty.backdrop.${key}`);
  });
});

test("Rust and the window agree on the API number", () => {
  const rust = readFileSync(join(ROOT, "src-tauri/src/plugins.rs"), "utf8");
  expect(rust).toContain(`pub const API_VERSION: u32 = ${API_VERSION};`);
});
