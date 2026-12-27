// spaceLog.ts — this computer's space log (`src-tauri/src/space_log.rs`, `~/.argo/logs/space-YYYY-MM-DD.jsonl`).
//
// Written only when something happens (sync runs that did something or whose failure changed, actions taken by
// hand), not for the 15-second scans.
// Never pass tokens, signed URLs or note contents (Rust also drops `token` / `request` / `url` / `body` keys).
// Failing to write is silent (logging must not stop an operation).
//
// `event` has the Rheon v1 §4 shape (lower-case kebab-case, past participle) and is listed as `space:<event>`
// in rheon-protocol's registry. Update the registry whenever a name is added or changed (`argotty-space`'s
// `put` / `removed` / `download-requested` use the same table). Every failure is `failed`; `action` says what
// was attempted.

import { invoke } from "@tauri-apps/api/core";

export type SpaceEvent =
  // Sync
  | "synced"
  | "uploaded"
  | "downloaded"
  | "deferred"
  | "remote-deleted"
  | "remote-discarded"
  | "local-removed"
  | "set-aside"
  | "conflict-renamed"
  | "skipped"
  // Done by hand in the tab
  | "dir-created"
  | "note-created"
  | "renamed"
  | "moved"
  | "copied"
  | "moved-in"
  | "copied-in"
  | "clipboard-copied"
  | "cut"
  | "pasted"
  | "dropped"
  | "deleted"
  | "empty-dirs-removed"
  // Something failed (`action` says what)
  | "failed";

export function spaceLog(event: SpaceEvent, fields: Record<string, unknown> = {}): void {
  void invoke("space_log", { event, fields }).catch(() => undefined);
}

/** The failure string (Rust's failure key or an Error). */
export function errorText(e: unknown): string {
  if (e instanceof Error) return "reason" in e ? String((e as { reason: unknown }).reason) : e.message;
  return String(e);
}
