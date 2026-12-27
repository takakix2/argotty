// Where a new pane opens.
//
// Breakage is silent (a pane opens wherever it is), so the place is checked here.
import { expect, test } from "bun:test";
import { startInFor } from "../../src/paneStartDir";

test("the first pane starts where the app was launched, whatever the setting says", () => {
  expect(startInFor({ kind: "first" }, "home")).toEqual({ kind: "launch" });
  expect(startInFor({ kind: "first" }, "inherit")).toEqual({ kind: "launch" });
});

// With a negative control: if `home` and `inherit` gave the same answer, the setting is not being read.
test("a new tab or split follows newTabCwd", () => {
  expect(startInFor({ kind: "new", from: "t1" }, "inherit")).toEqual({ kind: "inherit", sessionId: "t1" });
  expect(startInFor({ kind: "new", from: "t1" }, "home")).toEqual({ kind: "home" });
});

// Windows: the process cannot be read, so the place the source pane's shell reported goes along.
test("inherit carries the source pane's reported place when there is one", () => {
  expect(startInFor({ kind: "new", from: "t1" }, "inherit", "C:\\work")).toEqual({
    kind: "inherit",
    sessionId: "t1",
    reportedCwd: "C:\\work",
  });
  // Control: none reported → the key is absent (Rust then has only the process to go on).
  expect(startInFor({ kind: "new", from: "t1" }, "inherit", undefined)).toStrictEqual({ kind: "inherit", sessionId: "t1" });
  // `home` does not inherit, so a reported place is ignored.
  expect(startInFor({ kind: "new", from: "t1" }, "home", "C:\\work")).toEqual({ kind: "home" });
});

test("inherit without a pane to inherit from falls back to home", () => {
  expect(startInFor({ kind: "new" }, "inherit")).toEqual({ kind: "home" });
  expect(startInFor({ kind: "new", from: "" }, "inherit")).toEqual({ kind: "home" });
});

test("an unknown or missing setting is treated as home", () => {
  expect(startInFor({ kind: "new", from: "t1" }, undefined)).toEqual({ kind: "home" });
  expect(startInFor({ kind: "new", from: "t1" }, "somewhere")).toEqual({ kind: "home" });
});
