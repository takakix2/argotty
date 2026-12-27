// devLog.ts — sends the dev window's console.warn / console.error and uncaught exceptions to the `bun tauri
// dev` terminal.
//
// Call it only inside `import.meta.env.DEV` in `main.ts` (release builds must not contain it;
// `scripts/verify-dist.mjs` checks for the string `argotty_dev_log`). The Rust side (`dev_log.rs`) also
// writes only in debug builds. Without this, a failure reported only by console.warn (e.g. space sync) looks
// like "nothing happens" in the dev window.

import { invoke } from "@tauri-apps/api/core";

function show(v: unknown): string {
  // A WebKit stack does not contain the message (only "api@..."), so the name and content go first.
  if (v instanceof Error) return `${v.name}: ${v.message}${"reason" in v ? ` (${String((v as { reason: unknown }).reason)})` : ""}\n${v.stack ?? ""}`;
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function send(level: string, args: unknown[]): void {
  // Stay silent if it cannot be sent (calling console here would loop back to this).
  void invoke("argotty_dev_log", { level, text: args.map(show).join(" ") }).catch(() => undefined);
}

export function installDevLog(): void {
  for (const level of ["warn", "error"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      original(...args);
      send(level, args);
    };
  }
  window.addEventListener("error", (e) => send("uncaught", [e.error ?? e.message]));
  window.addEventListener("unhandledrejection", (e) => send("unhandled rejection", [e.reason]));
}
