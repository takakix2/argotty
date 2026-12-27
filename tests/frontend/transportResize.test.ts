// PTY size: one call in flight per session, latest wins.
//
// `pty_resize` is an async Tauri command, so each call is its own task and the arrival order is
// undefined (same cause as in `transportWrite.test.ts`). Dozens of resizes during a drag could leave an
// old width arriving last. Two things are guaranteed here: at most one call in flight, and the last
// requested size is always the last one sent.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";
import type { ShellSession } from "../../src/session";

interface Call {
  sessionId: string;
  cols: number;
  rows: number;
  release: () => void;
}

let calls: Call[] = [];
let failNext = false;
/** Keeps the invoke held, so it stays in flight from the caller's point of view. */
const invokeMock = mock((_command: string, args: Record<string, unknown>) => {
  return new Promise((resolve, reject) => {
    const fail = failNext;
    failNext = false;
    calls.push({
      sessionId: args.sessionId as string,
      cols: args.cols as number,
      rows: args.rows as number,
      release: () => (fail ? reject(new Error("resize failed")) : resolve(null)),
    });
  });
});

mock.module("@tauri-apps/api/core", () => tauriCoreMock({ invoke: invokeMock }));

const { resizeTransport } = await import("../../src/transportResize");

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const session = (id = "s1") => ({ id }) as unknown as ShellSession;
const sizes = () => calls.map((c) => `${c.cols}x${c.rows}`);

/** Releases the held calls in order, waiting for each next one to appear. */
async function releaseAll() {
  for (let i = 0; i < calls.length; i++) {
    calls[i].release();
    await tick();
  }
}

beforeEach(() => {
  calls = [];
  failNext = false;
  invokeMock.mockClear();
});

describe("resizeTransport", () => {
  test("always one in flight (the second does not go until the first returns)", async () => {
    const s = session();
    resizeTransport(s, 81, 24);
    resizeTransport(s, 82, 24);
    resizeTransport(s, 83, 24);
    await tick();
    expect(sizes()).toEqual(["81x24"]);
  });

  test("of the sizes that arrive meanwhile only the latest is sent", async () => {
    const s = session();
    resizeTransport(s, 81, 24);
    for (let c = 82; c <= 140; c++) resizeTransport(s, c, 40);
    await tick();
    await releaseAll();
    expect(sizes()).toEqual(["81x24", "140x40"]);
  });

  test("the last size asked for is always sent last (also when ending narrower)", async () => {
    const s = session();
    resizeTransport(s, 140, 40);
    resizeTransport(s, 120, 40);
    resizeTransport(s, 79, 24);
    await tick();
    await releaseAll();
    const sent = sizes();
    expect(sent[sent.length - 1]).toBe("79x24");
  });

  test("the same size is not sent twice in a row", async () => {
    const s = session();
    resizeTransport(s, 100, 30);
    await tick();
    await releaseAll();
    resizeTransport(s, 100, 30);
    await tick();
    expect(sizes()).toEqual(["100x30"]);
  });

  test("a failure does not stop the loop, and asking for the same size again resends it", async () => {
    const s = session();
    const err = console.error;
    console.error = () => {};
    try {
      failNext = true;
      resizeTransport(s, 100, 30);
      await tick();
      await releaseAll();
      resizeTransport(s, 100, 30);
      await tick();
      await releaseAll();
      expect(sizes()).toEqual(["100x30", "100x30"]);
    } finally {
      console.error = err;
    }
  });

  test("one slot per session (one in flight does not hold the other)", async () => {
    resizeTransport(session("a"), 90, 30);
    resizeTransport(session("b"), 91, 30);
    await tick();
    expect(calls.map((c) => c.sessionId)).toEqual(["a", "b"]);
  });
});
