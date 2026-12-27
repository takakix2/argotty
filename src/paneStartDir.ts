/**
 * Decides where a new pane opens. Rust turns it into a path (`StartIn` in `pty.rs`).
 *
 * The rules:
 * - first pane → `launch` (where the app was started; `$HOME` only when started by launchd, which Rust detects)
 * - new tab, split → the `newTabCwd` setting: `home` → `home`; `inherit` → inherit from the source pane
 *
 * Pure (no Tauri): `ptySession.ts` pulls in Tauri and cannot easily be tested (same reason as
 * `defaultShellChoice.ts`).
 */

/** `startIn` of `pty_open`. Same shape as Rust's `StartIn` (`#[serde(tag = "kind")]`). */
export type StartIn =
  | { kind: "launch" }
  | { kind: "home" }
  // `reportedCwd`: where the source pane's shell said it is (OSC 7 / OSC 9;9, `reportedCwd.ts`). Rust uses it
  // only when it cannot read the source pane's process (Windows), and only if it is a directory that exists.
  | { kind: "inherit"; sessionId: string; reportedCwd?: string };

/** Where the pane comes from. `from` is the source pane (the one in view before a new tab, or the one split). */
export type PaneOrigin = { kind: "first" } | { kind: "new"; from?: string };

/**
 * `reportedCwd` is the source pane's directory as its shell reported it, when the process could not be read
 * (`session.cwd` without `cwdFromProcess`). Pass `undefined` otherwise — the process is the better source.
 */
export function startInFor(origin: PaneOrigin, newTabCwd: string | undefined, reportedCwd?: string): StartIn {
  if (origin.kind === "first") return { kind: "launch" };
  // With no source pane (e.g. after closing the last tab) there is nothing to inherit, so `home`.
  if (newTabCwd === "inherit" && origin.from) {
    return reportedCwd
      ? { kind: "inherit", sessionId: origin.from, reportedCwd }
      : { kind: "inherit", sessionId: origin.from };
  }
  return { kind: "home" };
}
