import { beforeEach, describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";
import type { ShellSession } from "../../src/session";

// Paste has to go through xterm, because xterm is what wraps the text in the
// bracketed-paste markers the shell asked for. Writing the raw text straight to
// the PTY makes a multi-line paste arrive as plain newlines, and the shell's
// line editor runs each line as it lands -- without anyone pressing Return.
//
// The shell asks to be protected: bash has had bracketed paste on by default since 5.1. It is the guard
// against pasting a block containing something like `sudo rm ...`.
//
// So what these tests pin is not a string but a route: terminal.paste(), and no
// direct transport write from the paste path.

let clipboardText: string | null = "";
const readTextMock = mock(async () => clipboardText);
const writeTextMock = mock(async (_text: string) => {});

let invokeCalls: unknown[][] = [];
const invokeMock = mock(async (...args: unknown[]) => {
  invokeCalls.push(args);
  return null;
});

mock.module("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: readTextMock,
  writeText: writeTextMock,
}));
mock.module("@tauri-apps/api/core", () => tauriCoreMock({ invoke: invokeMock }));

const { pasteToTerminal } = await import("../../src/clipboard");

let pasted: string[] = [];

function fakeSession(): ShellSession {
  return {
    id: "s1",
    terminal: {
      paste: (text: string) => {
        pasted.push(text);
      },
    },
  } as unknown as ShellSession;
}

beforeEach(() => {
  pasted = [];
  invokeCalls = [];
  clipboardText = "echo one\necho two\necho three";
});

describe("pasteToTerminal", () => {
  test("routes the paste through xterm", async () => {
    await pasteToTerminal(fakeSession());
    expect(pasted).toEqual(["echo one\necho two\necho three"]);
  });

  test("does not write to the transport directly", async () => {
    await pasteToTerminal(fakeSession());
    expect(invokeCalls).toEqual([]);
  });

  test("an empty clipboard pastes nothing at all", async () => {
    clipboardText = "";
    await pasteToTerminal(fakeSession());
    expect(pasted).toEqual([]);

    clipboardText = null;
    await pasteToTerminal(fakeSession());
    expect(pasted).toEqual([]);
  });
});
