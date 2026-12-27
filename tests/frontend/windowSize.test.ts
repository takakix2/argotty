import { describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";
import { tauriEventMock } from "./tauriEventMock";

mock.module("@tauri-apps/api/core", () => tauriCoreMock({ invoke: mock(() => Promise.resolve()) }));
mock.module("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
mock.module("@tauri-apps/api/event", () => tauriEventMock());

const { parseLegacy, sizeLabel, sizeToRemember } = await import("../../src/windowSize");

describe("sizeToRemember", () => {
  test("a size other than the default is remembered as w/h", () => {
    expect(sizeToRemember({ w: 1400, h: 900 })).toEqual({ w: 1400, h: 900 });
  });
  test("the default size clears the setting, so Reset to default stays 'Default'", () => {
    expect(sizeToRemember({ w: 1024, h: 720 })).toBeNull();
  });
  test("the columns and rows ride along when known", () => {
    expect(sizeToRemember({ w: 1400, h: 900, cols: 160, rows: 40 })).toEqual({ w: 1400, h: 900, cols: 160, rows: 40 });
  });
});

describe("parseLegacy (what 0.3.21 and before kept in localStorage)", () => {
  test("reads w/h and, when present, cols/rows", () => {
    expect(parseLegacy('{"w":1210,"h":1338,"cols":99,"rows":55}')).toEqual({ w: 1210, h: 1338, cols: 99, rows: 55 });
    expect(parseLegacy('{"w":1210,"h":1338}')).toEqual({ w: 1210, h: 1338 });
  });
  test("nothing or junk is null", () => {
    expect(parseLegacy(null)).toBeNull();
    expect(parseLegacy("{")).toBeNull();
    expect(parseLegacy('{"w":"x"}')).toBeNull();
  });
});

describe("sizeLabel", () => {
  test("columns × rows first, like the readout in the pane, with the pixels after", () => {
    expect(sizeLabel({ w: 1024, h: 1218, cols: 120, rows: 52 }, "{cols} × {rows}（{w} × {h} px）")).toBe("120 × 52（1024 × 1218 px）");
  });
  test("a size saved by an older version has only pixels", () => {
    expect(sizeLabel({ w: 1024, h: 1218 }, "{cols} × {rows}")).toBe("1024 × 1218 px");
  });
});

