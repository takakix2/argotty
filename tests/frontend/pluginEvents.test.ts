import { beforeEach, describe, expect, test } from "bun:test";
import { clearPluginEventHandlers, emitPluginEvent, onPluginEvent } from "../../src/pluginEvents";

beforeEach(() => clearPluginEventHandlers());

describe("plugin events", () => {
  test("a listener gets what was emitted, and stops when it says so", () => {
    const seen: string[] = [];
    const off = onPluginEvent("bell", (p) => seen.push(p.pane));
    emitPluginEvent("bell", { pane: "shell-1" });
    off();
    emitPluginEvent("bell", { pane: "shell-2" });
    expect(seen).toEqual(["shell-1"]);
  });
  test("one listener throwing does not keep the others from hearing", () => {
    const seen: string[] = [];
    onPluginEvent("cwd", () => {
      throw new Error("a plugin's bug");
    });
    onPluginEvent("cwd", (p) => seen.push(p.cwd));
    expect(() => emitPluginEvent("cwd", { pane: "shell-1", cwd: "/tmp" })).not.toThrow();
    expect(seen).toEqual(["/tmp"]);
  });
  test("a listener cannot change what the next one receives", () => {
    const seen: string[] = [];
    onPluginEvent("notify", (p) => {
      (p as { text: string }).text = "tampered";
    });
    onPluginEvent("notify", (p) => seen.push(p.text));
    emitPluginEvent("notify", { pane: "shell-1", text: "done" });
    expect(seen).toEqual(["done"]);
  });
  test("an unknown name, or something that is not a function, is not registered", () => {
    // @ts-expect-error a name the app never emits
    const off = onPluginEvent("keystroke", () => {});
    expect(typeof off).toBe("function");
    // @ts-expect-error not a function
    expect(typeof onPluginEvent("bell", "nope")).toBe("function");
    expect(() => emitPluginEvent("bell", { pane: "shell-1" })).not.toThrow();
  });
});
