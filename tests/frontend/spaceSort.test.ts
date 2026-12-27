import { describe, expect, test } from "bun:test";
import { elapsed, folderSizes, sortSpaceItems, usageMeter } from "../../src/spaceSort";

const MB = 1024 * 1024;
const items = [
  { path: "b.png", size: 3 * MB, updatedAt: 300 },
  { path: "a/shot.png", size: 5 * MB, updatedAt: 100 },
  { path: "a/deep/x.bin", size: 1 * MB, updatedAt: 200 },
  { path: "c.md", size: 3 * MB, updatedAt: 100 },
];
const paths = (xs: { path: string }[]) => xs.map((x) => x.path);

describe("space usage: sorting", () => {
  test("by size: the heaviest first, ties by path", () => {
    expect(paths(sortSpaceItems(items, "size"))).toEqual(["a/shot.png", "b.png", "c.md", "a/deep/x.bin"]);
  });

  test("by age: the oldest first, ties by path", () => {
    expect(paths(sortSpaceItems(items, "age"))).toEqual(["a/shot.png", "c.md", "a/deep/x.bin", "b.png"]);
  });

  test("by name: the path order", () => {
    expect(paths(sortSpaceItems(items, "name"))).toEqual(["a/deep/x.bin", "a/shot.png", "b.png", "c.md"]);
  });

  test("does not reorder what it was given", () => {
    const given = [...items];
    sortSpaceItems(given, "size");
    expect(given).toEqual(items);
  });
});

describe("space usage: folder totals", () => {
  test("every folder holds the sum of everything under it, keyed as the tree keys them", () => {
    const sizes = folderSizes(items);
    expect(sizes.get("a/")).toBe(6 * MB);
    expect(sizes.get("a/deep/")).toBe(1 * MB);
    expect(sizes.has("b.png")).toBe(false);
    expect([...sizes.keys()].sort()).toEqual(["a/", "a/deep/"]);
  });
});

describe("space usage: the meter", () => {
  test("yellow from 80%, red from 95%", () => {
    expect(usageMeter(79, 100)?.level).toBe("ok");
    expect(usageMeter(80, 100)?.level).toBe("warn");
    expect(usageMeter(94, 100)?.level).toBe("warn");
    expect(usageMeter(95, 100)?.level).toBe("full");
  });

  test("clamped to 0..1 (pending uploads can push used past the quota)", () => {
    expect(usageMeter(150, 100)?.frac).toBe(1);
    expect(usageMeter(-1, 100)?.frac).toBe(0);
  });

  test("no quota known (signed out, 0) draws no meter", () => {
    expect(usageMeter(10, 0)).toBeNull();
  });
});

describe("space usage: how long ago", () => {
  const now = 1_000_000_000_000;
  const day = 86_400_000;
  test("picks the largest whole unit", () => {
    expect(elapsed(now - 3 * 30 * day, now)).toEqual({ value: -3, unit: "month" });
    expect(elapsed(now - 2 * day, now)).toEqual({ value: -2, unit: "day" });
    expect(elapsed(now - 400 * day, now)).toEqual({ value: -1, unit: "year" });
    expect(elapsed(now - 90_000, now)).toEqual({ value: -1, unit: "minute" });
  });

  test("a time in the future (clock skew) is now, not 'in 3 days'", () => {
    expect(elapsed(now + 3 * day, now)).toEqual({ value: 0, unit: "second" });
  });
});

import { spaceRootLabel } from "../../src/spaceSort";

describe("the space's place, at the top of the tab", () => {
  test("under the home it is shortened to ~ and ends with a slash", () => {
    expect(spaceRootLabel("/home/u/.argo/space", "/home/u", false)).toBe("~/.argo/space/");
    expect(spaceRootLabel("/home/u/.argo/space/", "/home/u/", false)).toBe("~/.argo/space/");
  });
  test("outside the home, or before the home is known, the full path", () => {
    expect(spaceRootLabel("/data/argo/space", "/home/u", false)).toBe("/data/argo/space/");
    expect(spaceRootLabel("/home/u/.argo/space", undefined, false)).toBe("/home/u/.argo/space/");
  });
  test("Windows spells it with backslashes", () => {
    expect(spaceRootLabel("C:\\Users\\u\\.argo\\space", "C:\\Users\\u", true)).toBe("~\\.argo\\space\\");
  });
});
