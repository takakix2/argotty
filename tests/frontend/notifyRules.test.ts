// How notifications from the terminal are read (`notifyRules.ts`).
//
// Why: OSC 9 has three uses, `9;4` (progress), `9;9` (location, `reportedCwd.ts`) and otherwise a
// notification. Taking anything starting with a digit as a notification would make locations and progress "ring".
// The content comes from pane output, so strip control characters and limit the length.

import { describe, expect, test } from "bun:test";
import { notificationText } from "../../src/notifyRules";

describe("OSC 9", () => {
  test("plain text is a notification", () => {
    expect(notificationText(9, "Build finished")).toBe("Build finished");
  });
  test("numbered subcommands are not (progress 9;4, place 9;9)", () => {
    expect(notificationText(9, "4;3")).toBeNull();
    expect(notificationText(9, "4;1;50")).toBeNull();
    expect(notificationText(9, "9;C:\\Users\\u")).toBeNull();
    expect(notificationText(9, "4")).toBeNull();
  });
  test("empty is nothing", () => {
    expect(notificationText(9, "")).toBeNull();
    expect(notificationText(9, "   ")).toBeNull();
  });
});

describe("OSC 777", () => {
  test("notify;title;body", () => {
    expect(notificationText(777, "notify;make;done")).toBe("make: done");
    expect(notificationText(777, "notify;Claude Code;waiting; for you")).toBe("Claude Code: waiting; for you");
    expect(notificationText(777, "notify;only title")).toBe("only title");
  });
  test("other 777 subcommands are not notifications", () => {
    expect(notificationText(777, "precmd")).toBeNull();
  });
});

describe("OSC 99 (kitty)", () => {
  test("the payload after the metadata", () => {
    expect(notificationText(99, "i=1:d=0:p=title;Claude Code")).toBe("Claude Code");
    expect(notificationText(99, "i=1:p=body;waiting for input")).toBe("waiting for input");
  });
  test("no payload is nothing", () => {
    expect(notificationText(99, "i=1:p=close")).toBeNull();
  });
});

describe("what comes from the pane is cleaned", () => {
  test("control characters do not survive", () => {
    expect(notificationText(9, "a\nb\u0007c\u001b[31m")).toBe("a b c [31m");
  });
  test("long text is cut", () => {
    expect(notificationText(9, "x".repeat(500))?.length).toBe(200);
  });
});
