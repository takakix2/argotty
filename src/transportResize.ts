import { invoke } from "@tauri-apps/api/core";
import type { ShellSession } from "./session";

/**
 * The only way the PTY size is sent: one request in flight per session, and only the latest size kept.
 *
 * Why: like `pty_write`, `pty_resize` is a `#[tauri::command] pub async fn`, so every call runs as its own task and
 * arrival order is not defined (`transportWrite.ts` and `src-tauri/tests/write_ordering.rs`). Dragging the window
 * wider fires xterm's `onResize` dozens of times (80, 81, ... 140). Sent naively, an old width can arrive last,
 * leaving the PTY (ConPTY) narrow while xterm is wide; in Windows PowerShell a recalled history line then wraps at
 * the old width and breaks.
 *
 * Sizes are overwritten, not batched: unlike writes, intermediate sizes are meaningless. Whatever arrives while
 * one is in flight overwrites a single slot, and when it returns only the latest is sent.
 * Never call `invoke("pty_resize")` directly: a second call in flight loses the ordering guarantee.
 */

interface Size {
  cols: number;
  rows: number;
}

interface ResizeSlot {
  /** Latest size not sent yet. */
  pending?: Size;
  /** Last size sent successfully (the same size is not sent twice in a row). */
  sent?: Size;
  /** Whether the send loop is running (one request in flight). */
  draining: boolean;
}

const slots = new WeakMap<ShellSession, ResizeSlot>();

/** Set the PTY size to `cols` × `rows`. Under rapid calls, only the last size is guaranteed to arrive. */
export function resizeTransport(session: ShellSession, cols: number, rows: number): void {
  let slot = slots.get(session);
  if (!slot) {
    slot = { draining: false };
    slots.set(session, slot);
  }
  slot.pending = { cols, rows };
  if (!slot.draining) void drain(session, slot);
}

async function drain(session: ShellSession, slot: ResizeSlot): Promise<void> {
  slot.draining = true;
  try {
    while (slot.pending) {
      const size = slot.pending;
      slot.pending = undefined;
      if (slot.sent && slot.sent.cols === size.cols && slot.sent.rows === size.rows) continue;
      try {
        await invoke("pty_resize", { sessionId: session.id, cols: size.cols, rows: size.rows });
        slot.sent = size;
      } catch (error) {
        // Keep looping on failure (later sizes are still sent). `sent` is not updated, so the same size is
        // retried when asked again.
        console.error(error);
      }
    }
  } finally {
    // Nothing is left behind: there is no await between the `while` check and here (same reasoning as
    // `transportWrite.ts`).
    slot.draining = false;
  }
}
