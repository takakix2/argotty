import { invoke } from "@tauri-apps/api/core";
import { refreshFooter } from "./panes";
import { updateTabLabels } from "./tabs";
import { requestGitRefresh } from "./gitStatus";
import { currentSettings } from "./themes";
import { chooseDefaultShell } from "./defaultShellChoice";
import { sessions, type ShellSession } from "./session";
import { startInFor, type PaneOrigin, type StartIn } from "./paneStartDir";

/** Asks a live PTY for its current directory (does nothing where unreadable or on failure). */
async function adoptCurrentCwd(session: ShellSession): Promise<void> {
  try {
    const cwd = await invoke<string | null>("pty_cwd", { sessionId: session.id });
    if (!cwd || session.disposed) return;
    session.cwd = cwd;
    session.cwdFromProcess = true;
    updateTabLabels();
    requestGitRefresh(session);
  } catch (e) {
    console.warn("[pty] pty_cwd failed", e);
  }
}

/** Before opening a PTY, forgets what was known about the previous one. */
function forgetPreviousPeer(session: ShellSession): void {
  session.title = undefined; // drop the previous title
  session.ptyShell = undefined; // the started shell comes back in the reply (`$SHELL` is resolved in Rust)
  session.foregroundProcess = undefined; // the foreground process arrives again from the PTY
  session.cwd = undefined; // directory too (tab name)
  session.cwdFromProcess = undefined;
  session.placeAskedAt = performance.now(); // for a little while from now it is just "not arrived yet" (tab shows only the icon)
  session.git = undefined; // ask again once a directory arrives (`gitStatus.ts`)
}

/**
 * Starts the given shell on this pane's PTY. If `shell` is undefined, Rust resolves it to `$SHELL`
 * (/bin/bash if unset, powershell.exe on Windows). On failure writes the reason to the terminal and returns false.
 */
async function hostShell(
  session: ShellSession,
  shell: string | undefined,
  saveWorkspaceState: () => void,
  // Where to open (omitted: Rust treats it like the first pane, i.e. where the app was started, `$HOME` under
  // launchd).
  startIn?: StartIn,
): Promise<boolean> {
  forgetPreviousPeer(session);
  try {
    session.ptyShell = await invoke<string>("pty_open", {
      sessionId: session.id,
      shell: shell ?? null,
      cwd: null,
      startIn: startIn ?? null,
      cols: session.terminal.cols,
      rows: session.terminal.rows,
    });
    refreshFooter();
    saveWorkspaceState();
    return true;
  } catch (e) {
    session.terminal.write(`\x1b[31merror: ${e}\x1b[0m\r\n`);
    return false;
  }
}

/**
 * Reconnects a restored pane to the PTY with the same id (when only the webview reloaded).
 * `pty_open` returns a live PTY with that id without replacing it, so this gets back to the same
 * shell (`pty.rs`). With no PTY, a new one is started under the same id. Returns false only on failure.
 *
 * The terminal is reset (the screen is empty; Enter brings the prompt back). Only a webview reload
 * (mainly in development) comes through here, not reopening the app.
 */
export async function reattachPtySession(session: ShellSession): Promise<boolean> {
  session.terminal.reset();
  forgetPreviousPeer(session);
  try {
    session.ptyShell = await invoke<string>("pty_open", {
      sessionId: session.id,
      shell: null, // Rust resolves $SHELL (only matters when starting anew)
      cwd: null,
      cols: session.terminal.cols,
      rows: session.terminal.rows,
    });
    // The directory is sent only when it changes (`pty.rs`), so a reattached pane asks for it (tab name,
    // footer git).
    await adoptCurrentCwd(session);
    refreshFooter();
    return true;
  } catch (e) {
    console.error("[pty] reattach failed:", e);
    session.terminal.write(`\x1b[31mreattach failed: ${e}\x1b[0m\r\n`);
    return false;
  }
}

/**
 * Starts a shell in a new pane (at startup, new tab, split).
 *
 * Starts the default shell (`defaultShell`), falling back to `$SHELL`. If that fails too, the pane
 * stays and shows the reason (`hostShell` has written what happened).
 */
export async function startShellInNewPane(
  session: ShellSession,
  saveWorkspaceState: () => void,
  origin: PaneOrigin,
): Promise<void> {
  // Where the source pane's shell said it is — only when the process could not be read (Windows); where it
  // can, Rust reads the source pane's process itself and that is the better answer.
  const source = origin.kind === "new" && origin.from ? sessions.get(origin.from) : undefined;
  const reported = source && !source.cwdFromProcess ? source.cwd : undefined;
  const startIn = startInFor(origin, currentSettings.newTabCwd, reported);
  const shell = chooseDefaultShell(currentSettings.defaultShell ?? "");
  if (await hostShell(session, shell, saveWorkspaceState, startIn)) return;
  if (shell !== undefined && (await hostShell(session, undefined, saveWorkspaceState, startIn))) return;
  session.terminal.write("\x1b[2mno shell could be started — check defaultShell in ~/.argo/config.toml\x1b[0m\r\n");
}
