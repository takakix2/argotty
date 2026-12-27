import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { SerializeAddon } from "@xterm/addon-serialize";
import type { WebglAddon } from "@xterm/addon-webgl";
import type { RendererStatus } from "./rendererDiag";
import type { GitStatus } from "./gitStatus";
import { invoke } from "@tauri-apps/api/core";
import { createTerminalBundle } from "./terminalSetup";
import { installTerminalBufferPersistence, restoreTerminalBuffer } from "./terminalPersistence";
import { installSessionEventHandlers } from "./sessionEvents";
import { installTerminalInputHandlers } from "./terminalInput";
import { serializeWorkspace, refreshFooter } from "./panes";
import { cwdFromOsc7, cwdFromOsc9 } from "./reportedCwd";
import { updateTabLabels } from "./tabs";
import { installAttention } from "./attention";
import { installProgress } from "./progress";
import { installOsc52 } from "./osc52";
import { requestGitRefresh } from "./gitStatus";
import { emitPluginEvent } from "./pluginEvents";

// ─── Session Types ────────────────────────────────────
/** One pane = one PTY. The app holds no shell of its own: a real shell runs inside the PTY. */
export interface ShellSession {
  id: string;
  terminal: Terminal;
  fitAddon: FitAddon;
  serializeAddon: SerializeAddon;
  tabNumber: number;
  unlistenFns: (() => void)[];
  /** The shell started in the PTY (returned by `pty_open`, e.g. `/bin/bash`). The footer and header
   *  show it via `shellLabel`. Set again whenever the PTY is reopened (`ptySession.ts`). */
  ptyShell?: string;
  /** The PTY's foreground process (arrives on `pty-foreground-{id}`, e.g. `zsh` / `vim`). Nothing is added
   *  when it equals the started shell (`ptyRunning` in `footerLabel.ts`). */
  foregroundProcess?: string;
  /** The pane's current location (arrives on `pty-cwd-{id}`, only on change). Names the tab (`tabLabel.ts`).
   *  Windows cannot read a process's cwd, so it stays undefined there and the tab shows the ship and its number.
   *  Where the process cannot be read, the shell may say it instead (OSC 7 / OSC 9;9, `reportedCwd.ts`). */
  cwd?: string;
  /** The place has come from the shell's process at least once (`pty-cwd-{id}`). From then on that is the
   *  source and what the shell prints about itself is not used: the process cannot be told a wrong place by
   *  a remote host or a crafted file. */
  cwdFromProcess?: boolean;
  /** When the PTY was opened (`performance.now()`). Until the location arrives the tab shows only the ship
   *  (`tabLabel.ts`). */
  placeAskedAt?: number;
  /** Git state at the current location (`gitStatus.ts`). null = outside a repo, unavailable, or off in
   *  settings. Shown in the footer. */
  git?: GitStatus | null;
  /** What the program in the pane last copied by itself (OSC 52, `osc52.ts`), until the next left press or key.
   *  The menu's Copy uses it when xterm has no selection (the program has the mouse). */
  programCopied?: string;
  /** True once the tab has been closed. */
  disposed: boolean;
  /** xterm's terminal title (OSC 2). Shown in the footer and pane header. */
  title?: string;
  /** The lazily loaded WebGL addon. Dispose it explicitly before terminal.dispose()
   *  (disposing the addon after xterm is torn down throws on an undefined _store). */
  webglAddon?: WebglAddon;
  /** What is drawing this pane now (for the diagnostics panel, `rendererDiag.ts`).
   *  `webglAddon` alone cannot tell "failed to load" from "was dropped" (both undefined). Different causes,
   *  different fixes, so it is kept separately. */
  rendererStatus?: RendererStatus;
  /** How many times the WebGL context has been lost. Never reset to 0: switching tabs reattaches and
   *  `rendererStatus` recovers to `webgl`, so by the time of a report the fact would be gone
   *  (`rendererDiag.ts`). */
  rendererLostCount?: number;
}

export const sessions = new Map<string, ShellSession>();
export let activeSessionId = "";
let tabCounter = 0;

export function getTabCounter(): number {
  return tabCounter;
}

export function setTabCounter(c: number): void {
  tabCounter = c;
}

export function setActiveSessionId(id: string): void {
  activeSessionId = id;
}

// ─── Workspace State Interfaces ───────────────────────
export interface TabState {
  id: string;
  tabNumber: number;
}

export interface WorkspaceState {
  activeTabId: string;
  tabCounter: number;
  tabs: TabState[];
}

export function saveWorkspaceState(): void {
  // Persistence is delegated to panes (tabs + split tree).
  try {
    localStorage.setItem("hsh-workspace", JSON.stringify(serializeWorkspace()));
  } catch (e) {
    console.warn("[workspace] save failed", e);
  }
}

// ─── Create Terminal Session ──────────────────────────
export async function createSession(restoreConfig?: TabState): Promise<ShellSession> {
  let id: string;
  let tNum: number;

  if (restoreConfig) {
    id = restoreConfig.id;
    tNum = restoreConfig.tabNumber;
    if (tabCounter < tNum) tabCounter = tNum;
  } else {
    tabCounter++;
    id = `shell-${tabCounter}`;

    // Smallest free tab number.
    const usedNumbers = new Set(Array.from(sessions.values()).map(s => s.tabNumber));
    tNum = 1;
    while (usedNumbers.has(tNum)) {
      tNum++;
    }
  }

  const { terminal, fitAddon, serializeAddon } = createTerminalBundle();

  const session: ShellSession = {
    id,
    terminal,
    fitAddon,
    serializeAddon,
    tabNumber: tNum,
    unlistenFns: [],
    disposed: false,
  };

  // On restore (restoreConfig present = the same session_id is reused), what happens to the screen buffer
  // depends on whether that PTY is still alive:
  //   alive -> only the WebView reloaded and the process runs on; the saved screen is live, so redraw it.
  //   gone  -> a real cold start. The shell is new; a leftover saved screen could not be told apart from
  //            live output, so do not redraw it.
  // Same rule for new tabs: ids restart at `shell-1`, so a "new" tab after a cold start can collide with a
  // previous id and replay a dead process's screen.
  const shellAlive = await invoke<boolean>("pty_exists", { sessionId: id }).catch(() => false);
  if (shellAlive) restoreTerminalBuffer(id, terminal);
  installTerminalBufferPersistence(id, terminal, serializeAddon, () => session.disposed);

  await installSessionEventHandlers(session);

  installTerminalInputHandlers(session);

  // Pick up the terminal title (OSC 2) for the footer and pane header. refreshFooter runs for any pane's
  // title, since headers of inactive panes are redrawn too. Not shown in the OS window title or tab (tabs are
  // narrow).
  terminal.onTitleChange((title) => {
    session.title = title;
    refreshFooter();
  });

  // The shell says where it is (OSC 7, and the OSC 9;9 form Windows Terminal documents). Used only where
  // the process cannot be read -- Windows -- so a tab there can show the directory too (`reportedCwd.ts`).
  const reported = (cwd: string | null): boolean => {
    if (cwd === null) return false;
    if (!session.cwdFromProcess && session.cwd !== cwd) {
      session.cwd = cwd;
      emitPluginEvent("cwd", { pane: id, cwd });
      updateTabLabels();
      requestGitRefresh(session); // the location changed, so the repo may have too
    }
    return true;
  };
  terminal.parser.registerOscHandler(7, (data) => reported(cwdFromOsc7(data)));
  terminal.parser.registerOscHandler(9, (data) => reported(cwdFromOsc9(data)));

  // Bell and "done" notifications (BEL, OSC 9 / 777 / 99): mark the tab of a pane not being watched, the
  // taskbar if the window is behind. OSC 9 is shared with the location above (9;9): the notification handler
  // rejects data starting with a digit and lets the location handler have it.
  installAttention(terminal, id);
  // A thin line at the pane's top while busy (OSC 9;4, `progress.ts`).
  installProgress(terminal);
  // A program copying to the clipboard (OSC 52, `osc52.ts`).
  installOsc52(session);


  sessions.set(id, session);
  return session;
}
