import { describe, expect, test } from "bun:test";
import { PLACE_WAIT_MS, placeToShow, SHIP_MIN_MS, shortenHome, stillWaitingForPlace, tabLabel } from "../../src/tabLabel";

describe("placeToShow", () => {
  test("a new tab keeps the ship for SHIP_MIN_MS even when the place is already there", () => {
    expect(placeToShow("/a", undefined, 1000, 1000 + SHIP_MIN_MS - 1)).toEqual({
      cwd: undefined,
      waiting: true,
      repaintAt: 1000 + SHIP_MIN_MS,
    });
    expect(placeToShow("/a", undefined, 1000, 1000 + SHIP_MIN_MS).cwd).toBe("/a");
  });
  test("a tab that shows a place keeps it while a new pane has none yet", () => {
    expect(placeToShow(undefined, "/a", 1000, 1001)).toEqual({ cwd: "/a", waiting: true, repaintAt: 1000 + PLACE_WAIT_MS });
    expect(placeToShow("/b", "/a", 1000, 1001).cwd).toBe("/b");
  });
  test("the kept place is dropped once the wait is over", () => {
    expect(placeToShow(undefined, "/a", 1000, 1000 + PLACE_WAIT_MS)).toEqual({ cwd: undefined, waiting: false });
  });
});

describe("shortenHome", () => {
  test("the home itself is ~", () => {
    expect(shortenHome("/Users/a", "/Users/a")).toBe("~");
    expect(shortenHome("/Users/a", "/Users/a/")).toBe("~");
  });
  test("inside the home starts with ~", () => {
    expect(shortenHome("/Users/a/dev/argotty", "/Users/a")).toBe("~/dev/argotty");
  });
  test("a sibling that only shares the prefix is not inside the home", () => {
    expect(shortenHome("/Users/ab/dev", "/Users/a")).toBe("/Users/ab/dev");
  });
  test("outside the home is left alone", () => {
    expect(shortenHome("/tmp", "/Users/a")).toBe("/tmp");
    expect(shortenHome("/", "/Users/a")).toBe("/");
  });
  test("Windows separators", () => {
    expect(shortenHome("C:\\Users\\owner\\dev", "C:\\Users\\owner")).toBe("~\\dev");
  });
  test("no home known: unchanged", () => {
    expect(shortenHome("/Users/a/dev", undefined)).toBe("/Users/a/dev");
    expect(shortenHome("/Users/a/dev", "")).toBe("/Users/a/dev");
  });
});

describe("tabLabel", () => {
  test("the path when the pane's place is known", () => {
    expect(tabLabel("/Users/a/dev", 2, "/Users/a", false)).toEqual({ text: "~/dev", ship: false });
  });
  test("only the ship while the place has not arrived yet", () => {
    expect(tabLabel(undefined, 3, "/Users/a", true)).toEqual({ text: "", ship: true });
    expect(tabLabel("", 3, "/Users/a", true)).toEqual({ text: "", ship: true });
  });
  test("the ship and the tab number when it never arrives, without a number for a single tab", () => {
    expect(tabLabel(undefined, 3, "/Users/a", false)).toEqual({ text: "3", ship: true });
    expect(tabLabel(undefined, 3, "/Users/a", false, true)).toEqual({ text: "", ship: true });
  });
  test("waiting lasts PLACE_WAIT_MS from when the PTY was opened", () => {
    expect(stillWaitingForPlace(undefined, 5000)).toBe(true); // not opened yet
    expect(stillWaitingForPlace(1000, 1000 + PLACE_WAIT_MS - 1)).toBe(true);
    expect(stillWaitingForPlace(1000, 1000 + PLACE_WAIT_MS)).toBe(false);
  });
});
