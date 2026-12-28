import { describe, expect, test } from "bun:test";
import { movedIndex } from "../../src/tabOrder";

describe("movedIndex", () => {
  test("moves a middle tab each way", () => {
    expect(movedIndex(2, 5, "left")).toBe(1);
    expect(movedIndex(2, 5, "right")).toBe(3);
    expect(movedIndex(2, 5, "first")).toBe(0);
    expect(movedIndex(2, 5, "last")).toBe(4);
  });

  test("does not move past either end", () => {
    expect(movedIndex(0, 3, "left")).toBeNull();
    expect(movedIndex(0, 3, "first")).toBeNull();
    expect(movedIndex(2, 3, "right")).toBeNull();
    expect(movedIndex(2, 3, "last")).toBeNull();
  });

  test("does nothing with one tab or an unknown tab", () => {
    expect(movedIndex(0, 1, "right")).toBeNull();
    expect(movedIndex(-1, 3, "right")).toBeNull();
  });
});
