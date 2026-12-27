import { beforeEach, describe, expect, test } from "bun:test";
import { startPlugin } from "../../src/pluginApi";
import { clearPluginEventHandlers, emitPluginEvent } from "../../src/pluginEvents";
import { addedEffectPresets, clearAddedEffectPresets } from "../../src/effectRules";
import { errorLine, pluginSettingsKey } from "../../src/pluginLoader";

beforeEach(() => {
  clearAddedEffectPresets();
  clearPluginEventHandlers();
});

describe("a plugin's start and stop", () => {
  test("stopping removes what it registered through the entrance, even with no cleanup of its own", () => {
    const heard: string[] = [];
    const plugin = startPlugin(
      "p",
      (argotty) => {
        argotty.effect.addPreset("mine", { scanline: 0.5 });
        argotty.on("bell", (e) => heard.push(e.pane));
      },
      () => "",
    );
    emitPluginEvent("bell", { pane: "a" });
    plugin.stop();
    emitPluginEvent("bell", { pane: "b" });
    expect(heard).toEqual(["a"]);
    expect(addedEffectPresets()).toEqual([]);
  });
  test("its own cleanup is called once, and a cleanup that throws does not stop the rest", () => {
    let cleaned = 0;
    const plugin = startPlugin(
      "p",
      (argotty) => {
        argotty.effect.addPreset("mine", {});
        return () => {
          cleaned += 1;
          throw new Error("a plugin's bug");
        };
      },
      () => "",
    );
    plugin.stop();
    plugin.stop();
    expect(cleaned).toBe(1);
    expect(addedEffectPresets()).toEqual([]);
  });
  test("a cleanup that arrives after the plugin was stopped is called then", async () => {
    let cleaned = 0;
    const plugin = startPlugin("p", async () => () => void (cleaned += 1), () => "");
    plugin.stop();
    expect(cleaned).toBe(0);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleaned).toBe(1);
  });
  test("a plugin that throws while starting leaves nothing behind", () => {
    const heard: string[] = [];
    expect(() =>
      startPlugin(
        "p",
        (argotty) => {
          argotty.effect.addPreset("mine", {});
          argotty.on("bell", (e) => heard.push(e.pane));
          throw new Error("half way");
        },
        () => "",
      ),
    ).toThrow("half way");
    emitPluginEvent("bell", { pane: "a" });
    expect(heard).toEqual([]);
    expect(addedEffectPresets()).toEqual([]);
  });
  test("a stopped plugin can register nothing more", () => {
    let late: (() => void) | undefined;
    const heard: string[] = [];
    const plugin = startPlugin(
      "p",
      (argotty) => {
        late = () => {
          argotty.effect.addPreset("late", {});
          argotty.on("bell", (e) => heard.push(e.pane));
        };
      },
      () => "",
    );
    plugin.stop();
    late?.();
    emitPluginEvent("bell", { pane: "a" });
    expect(heard).toEqual([]);
    expect(addedEffectPresets()).toEqual([]);
  });
  test("one plugin cannot take or remove another's preset", () => {
    const a = startPlugin("a", (argotty) => void argotty.effect.addPreset("shared", { scanline: 0.1 }, "A"), () => "");
    let taken: boolean | undefined;
    const b = startPlugin("b", (argotty) => void (taken = argotty.effect.addPreset("shared", { scanline: 0.9 }, "B")), () => "");
    expect(taken).toBe(false);
    b.stop();
    expect(addedEffectPresets()).toEqual([{ name: "shared", label: "A" }]);
    a.stop();
  });
});

describe("the loader's small rules", () => {
  test("the settings key changes with the switch and the set of names, not their order", () => {
    const on = { pluginsEnabled: true, plugins: ["b", "a"] };
    expect(pluginSettingsKey(on)).toBe(pluginSettingsKey({ pluginsEnabled: true, plugins: ["a", "b"] }));
    expect(pluginSettingsKey(on)).not.toBe(pluginSettingsKey({ pluginsEnabled: true, plugins: ["a"] }));
    // With the switch off nothing is loaded, whatever the list says.
    expect(pluginSettingsKey({ pluginsEnabled: false, plugins: ["a"] })).toBe(
      pluginSettingsKey({ pluginsEnabled: false, plugins: [] }),
    );
  });
  test("an error becomes one short line", () => {
    expect(errorLine(new TypeError("x is\n not a function"))).toBe("TypeError: x is not a function");
    expect(errorLine("z".repeat(999)).length).toBe(300);
  });
});
