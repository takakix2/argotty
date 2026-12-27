// gitStatus.ts: shows the current pane's git state (branch, ahead / behind, number of changes) in the footer.
//
// The query is Rust's `git_status` (`src-tauri/src/git_status.rs`, `--no-optional-locks`, 2-second
// limit). Only "when to ask" and "not asking too often" live here.
// Triggers:
//   - back at the prompt (OSC 133;A / D): right after `git commit` / `checkout` in the pane
//   - the location changed (`pty-cwd`; on Windows, the shell's report)
//   - drawing the footer, if it has been a while (switching panes)
//   - every 10 seconds (the active pane, while the window is focused): commits by other panes or agents
//   - the modification time of the active pane's `.git` files (HEAD, index, logs/HEAD, packed-refs,
//     FETCH_HEAD) moved (stat every second, no git process, `stamp` in `git_view.rs`): commit / fetch by
//     other panes or agents
// Only one query per pane runs at a time; requests made meanwhile are merged into one more afterwards.
// Just rewriting a file (not added yet) does not move `.git`; the 10-second poll catches that.

import type { Terminal } from "@xterm/xterm";
import { invoke } from "@tauri-apps/api/core";
import { sessions, activeSessionId, type ShellSession } from "./session";
import { currentSettings } from "./themes";
import { refreshFooter } from "./panes";
import { GitRefresher, STALE_MS } from "./gitRefresher";

/** What `git_status` returns (Rust's `GitStatus`). */
export interface GitStatus {
  branch: string | null;
  oid: string | null;
  ahead: number | null;
  behind: number | null;
  changed: number;
  conflicted: number;
  untracked: number;
}

/** Interval for re-asking the active pane while the window is focused. */
const POLL_MS = 10_000;

const refreshers = new Map<string, GitRefresher>();

function refresherFor(session: ShellSession): GitRefresher {
  let r = refreshers.get(session.id);
  if (!r) {
    r = new GitRefresher(() => queryInto(session));
    refreshers.set(session.id, r);
  }
  return r;
}

async function queryInto(session: ShellSession): Promise<void> {
  const cwd = session.cwd;
  let next: GitStatus | null = null;
  if (cwd && currentSettings.footerGit) {
    try {
      next = await invoke<GitStatus | null>("git_status", { cwd });
    } catch (e) {
      console.warn("[git] git_status failed", e);
    }
  }
  if (session.disposed) return;
  if (JSON.stringify(next) !== JSON.stringify(session.git ?? null)) {
    session.git = next;
    if (session.id === activeSessionId) refreshFooter();
  }
}

/** Re-asks this pane's git state (throttled). Does nothing if the setting is off. */
export function requestGitRefresh(session: ShellSession): void {
  if (!currentSettings.footerGit || session.disposed) return;
  refresherFor(session).request();
}

/** Called when drawing the footer: re-asks if it has been a while (e.g. right after switching panes). */
export function refreshGitIfStale(session: ShellSession): void {
  if (!currentSettings.footerGit) return;
  const r = refresherFor(session);
  if (r.sinceLastStart() > STALE_MS) r.request();
}

/** Re-asks when back at the prompt: OSC 133;A = next prompt, D = end of command.
 *  Returns `false`: `clickToMove.ts` listens to the same OSC 133, so it must not be consumed. */
export function installGitWatch(terminal: Terminal, session: ShellSession): () => void {
  const osc = terminal.parser.registerOscHandler(133, (data) => {
    const mark = data.charAt(0);
    if (mark === "A" || mark === "D") requestGitRefresh(session);
    return false;
  });
  return () => {
    osc.dispose();
    refreshers.get(session.id)?.dispose();
    refreshers.delete(session.id);
  };
}

/** Applies the setting toggle (changes from the settings window arrive here through `applySettingsToAll` too). */
export function applyFooterGitSetting(): void {
  if (!currentSettings.footerGit) {
    let changed = false;
    for (const s of sessions.values()) {
      if (s.git) changed = true;
      s.git = null;
    }
    if (changed) refreshFooter();
    return;
  }
  const active = sessions.get(activeSessionId);
  if (active) requestGitRefresh(active);
}

/** Interval for checking `.git` modification times (stat only, no git process, `stamp` in `git_view.rs`). */
const STAMP_MS = 1_000;
const lastStamps = new Map<string, string>();
let stampInFlight = false;

/** Whether the active pane's `.git` moved (commit / checkout / reset / add / fetch); if so, re-asks.
 *  Picks up commits by other panes or agents without waiting for the 10-second poll. The first call only
 *  records. */
async function checkStamp(): Promise<void> {
  if (stampInFlight || !currentSettings.footerGit || !document.hasFocus()) return;
  const active = sessions.get(activeSessionId);
  if (!active?.cwd) return;
  const key = `${active.id}\u0000${active.cwd}`;
  stampInFlight = true;
  try {
    const stamp = await invoke<string | null>("git_stamp", { cwd: active.cwd });
    const before = lastStamps.get(key);
    if (stamp === null) {
      lastStamps.delete(key);
      return;
    }
    lastStamps.set(key, stamp);
    if (before !== undefined && before !== stamp) requestGitRefresh(active);
  } catch (e) {
    console.warn("[git] git_stamp failed", e);
  } finally {
    stampInFlight = false;
  }
}

let pollStarted = false;
/** While the window is focused, checks the active pane's `.git` every second and re-asks if it moved, and
 *  also re-asks every 10 seconds (rewriting files does not move `.git`, so unstaged changes need it).
 *  Call once from `main.ts`. */
export function startGitPolling(): void {
  if (pollStarted) return;
  pollStarted = true;
  setInterval(() => void checkStamp(), STAMP_MS);
  setInterval(() => {
    if (!document.hasFocus()) return;
    const active = sessions.get(activeSessionId);
    if (active) requestGitRefresh(active);
  }, POLL_MS);
}
