// Writes to the PTY go one at a time per session.
//
// `pty_write` is a Tauri async command, so each call is a separate task, and chunks spawned in order get
// reordered most of the time (see `src-tauri/tests/write_ordering.rs`; the source is the spawn itself, not the
// number of workers).
//
// Restoring the order on the Rust side would need sequence numbers and reassembly, but if the frontend keeps at
// most one in flight there is nothing to reorder. That invariant is what this guards.
//
// Plain one-at-a-time would be slow, so chunks are batched instead of waiting. The round-trip count test below
// checks the cost: a burst takes at most two round trips.
import { beforeEach, describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";
import type { ShellSession } from "../../src/session";

interface Call {
  command: string;
  data: string;
  release: () => void;
}

let calls: Call[] = [];
/** Holds the invoke (from the caller's side it stays in flight). */
const invokeMock = mock((command: string, args: Record<string, unknown>) => {
  return new Promise((resolve, reject) => {
    calls.push({
      command,
      data: args.data as string,
      release: () => (failNext ? reject(new Error("write failed")) : resolve(null)),
    });
  });
});
let failNext = false;

mock.module("@tauri-apps/api/core", () => tauriCoreMock({ invoke: invokeMock }));

const { writeToTransport } = await import("../../src/transportWrite");

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function session(id = "s1"): ShellSession {
  return { id } as unknown as ShellSession;
}

beforeEach(() => {
  calls = [];
  failNext = false;
});

describe("writeToTransport", () => {
  test("always one in flight (the second does not go until the first returns)", async () => {
    const s = session();
    void writeToTransport(s, "a");
    void writeToTransport(s, "b");
    void writeToTransport(s, "c");
    await tick();

    expect(calls.length).toBe(1);
    expect(calls[0].data).toBe("a");
  });

  test("what piled up goes out bundled in one call (round trips do not grow with the burst)", async () => {
    const s = session();
    void writeToTransport(s, "a");
    await tick();
    for (const ch of "bcdefghij") void writeToTransport(s, ch);
    await tick();

    calls[0].release();
    await tick();

    // The first call carries "a", the second the remaining 9 characters together: two round trips.
    expect(calls.length).toBe(2);
    expect(calls[1].data).toBe("bcdefghij");
  });

  test("bytes arrive in the order sent", async () => {
    const s = session();
    const sent = "abcdefghijklmnop".split("");
    for (const ch of sent) void writeToTransport(s, ch);

    let released = 0;
    while (released < calls.length) {
      // The invariant itself: at most one unresolved invoke at any time.
      expect(calls.length - released).toBe(1);
      calls[released].release();
      released += 1;
      await tick();
    }

    expect(calls.map((c) => c.data).join("")).toBe(sent.join(""));
  });

  test("the target is pty_write", async () => {
    void writeToTransport(session("p"), "x");
    await tick();
    expect(calls.map((c) => c.command)).toEqual(["pty_write"]);
  });

  test("different sessions do not wait for each other", async () => {
    void writeToTransport(session("a"), "1");
    void writeToTransport(session("b"), "2");
    await tick();

    expect(calls.length).toBe(2);
  });

  test("the caller's Promise settles when **its own bytes** have gone", async () => {
    const s = session();
    let firstDone = false;
    let secondDone = false;
    void writeToTransport(s, "a").then(() => (firstDone = true));
    await tick();
    void writeToTransport(s, "b").then(() => (secondDone = true));
    await tick();

    calls[0].release();
    await tick();
    expect(firstDone).toBe(true);
    expect(secondDone).toBe(false); // ← still in flight

    calls[1].release();
    await tick();
    expect(secondDone).toBe(true);
  });

  test("one failure does not end the loop (later input is not lost for good)", async () => {
    const s = session();
    // Attach the handler before release (afterwards it would be an unhandled rejection).
    const outcome = writeToTransport(s, "a").then(
      () => "resolved",
      (e: unknown) => (e as Error).message,
    );
    await tick();

    failNext = true;
    calls[0].release();
    expect(await outcome).toBe("write failed");
    failNext = false;

    void writeToTransport(s, "b");
    await tick();
    expect(calls.length).toBe(2);
    expect(calls[1].data).toBe("b");
  });

  test("an empty string makes no round trip", async () => {
    await writeToTransport(session(), "");
    expect(calls.length).toBe(0);
  });
});
