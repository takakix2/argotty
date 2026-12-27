import { describe, expect, test } from "bun:test";
import { placeTip } from "../../src/tooltip";

const view = { width: 1000, height: 700 };

describe("placeTip", () => {
  test("below the element, centred on it", () => {
    expect(placeTip({ left: 100, top: 10, bottom: 40, width: 200 }, { width: 80, height: 24 }, view)).toEqual({ left: 160, top: 46 });
  });
  test("above when there is no room below", () => {
    expect(placeTip({ left: 100, top: 660, bottom: 690, width: 200 }, { width: 80, height: 24 }, view)).toEqual({ left: 160, top: 630 });
  });
  test("kept inside the window at the edges", () => {
    expect(placeTip({ left: 0, top: 10, bottom: 40, width: 20 }, { width: 200, height: 24 }, view).left).toBe(4);
    expect(placeTip({ left: 980, top: 10, bottom: 40, width: 20 }, { width: 200, height: 24 }, view).left).toBe(796);
  });
});
