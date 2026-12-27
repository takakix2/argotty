import { invoke } from "@tauri-apps/api/core";
import type { ShellSession } from "./session";

/** The only way to write to the PTY, serialized per session.
 *
 *  `pty_write` is an async Tauri command, so calls in flight at the same time can be reordered (see
 *  `src-tauri/tests/write_ordering.rs`). Keeping exactly one in flight prevents that.
 *
 *  Data arriving while a write is in flight is collected into one chunk, so a burst costs at most one extra
 *  round trip. That is valid only because a PTY is a byte stream.
 *
 *  Do not call `invoke("pty_write")` directly: one bypass puts two writes in flight, and the fault only
 *  shows on fast typing, pasting or an IME commit. */

interface Waiter {
  resolve: () => void;
  reject: (reason: unknown) => void;
}

interface WriteQueue {
  /** Bytes not sent yet. */
  pending: string;
  /** Callers whose data is in `pending`. They settle together with the chunk. */
  waiters: Waiter[];
  /** Whether the send loop is running (= one write is in flight). */
  draining: boolean;
}

/** Keyed by the session object (not the id string), so the entry is garbage collected when the tab closes
 *  and needs no cleanup. */
const queues = new WeakMap<ShellSession, WriteQueue>();

/** Writes `data` to the PTY. The returned promise settles when that data has actually been sent.
 *  Callers should attach `.catch()` as usual (send failures are not swallowed here). */
export function writeToTransport(session: ShellSession, data: string): Promise<void> {
  if (!data) return Promise.resolve();

  let queue = queues.get(session);
  if (!queue) {
    queue = { pending: "", waiters: [], draining: false };
    queues.set(session, queue);
  }

  const settled = new Promise<void>((resolve, reject) => {
    queue.waiters.push({ resolve, reject });
  });
  queue.pending += data;

  if (!queue.draining) void drain(session, queue);
  return settled;
}

async function drain(session: ShellSession, queue: WriteQueue): Promise<void> {
  queue.draining = true;
  try {
    while (queue.pending) {
      // Take all of what has accumulated. The waiters at this moment own this chunk.
      const chunk = queue.pending;
      const waiters = queue.waiters;
      queue.pending = "";
      queue.waiters = [];

      try {
        await invoke("pty_write", { sessionId: session.id, data: chunk });
        for (const w of waiters) w.resolve();
      } catch (error) {
        // A failure does not end the loop: one failed write (say during a disconnect) must not stop all later
        // input. Only the owners of this chunk are told.
        for (const w of waiters) w.reject(error);
      }
    }
  } finally {
    // Nothing is left behind: there is no await between the `while` test and here, and JS is single threaded,
    // so `writeToTransport` cannot slip in between "found empty" and lowering the flag.
    // If an await is ever added in between, a branch re-checking `pending` afterwards is needed.
    queue.draining = false;
  }
}
