import { listen } from "@tauri-apps/api/event";
import { refreshFooter, closeSessionPane } from "./panes";
import { updateTabLabels } from "./tabs";
import type { ShellSession } from "./session";
import { requestGitRefresh } from "./gitStatus";
import { emitPluginEvent } from "./pluginEvents";
import { resizeTransport } from "./transportResize";

export async function installSessionEventHandlers(session: ShellSession): Promise<void> {
  const unlistenOutput = await listen<string>(`term-output-${session.id}`, (event) => {
    session.terminal.write(event.payload);
  });
  session.unlistenFns.push(unlistenOutput);

  // The PTY's child exited. The backend has already printed "[process exited]" through term-output, so
  // close the pane here (and the window if it was the last one), as Terminal.app and iTerm do.
  const unlistenPtyExit = await listen(`pty-exited-${session.id}`, () => {
    session.terminal.write("\r\n", () => {
      if (session.disposed) return;
      closeSessionPane(session.id);
    });
  });
  session.unlistenFns.push(unlistenPtyExit);

  // The process in the foreground of the PTY changed (`foreground_name` in `pty.rs`; sent only on change).
  // The footer and pane headings use it to name what is running, including `zsh` or `vim`, which set no title.
  const unlistenForeground = await listen<string>(`pty-foreground-${session.id}`, (event) => {
    session.foregroundProcess = event.payload || undefined;
    refreshFooter();
  });
  session.unlistenFns.push(unlistenForeground);

  // The pane's current directory changed (`pty.rs`; sent only on change, never on Windows). It names the tab.
  const unlistenCwd = await listen<string>(`pty-cwd-${session.id}`, (event) => {
    session.cwd = event.payload || undefined;
    if (event.payload) session.cwdFromProcess = true; // from here on the process is the source (`session.ts`)
    if (event.payload) emitPluginEvent("cwd", { pane: session.id, cwd: event.payload });
    updateTabLabels();
    requestGitRefresh(session); // a new directory may be a different repository (`gitStatus.ts`)
  });
  session.unlistenFns.push(unlistenCwd);

  // Do not invoke `pty_resize` directly: calls can arrive out of order, leaving an old width last
  // (`transportResize.ts`).
  session.terminal.onResize((size) => resizeTransport(session, size.cols, size.rows));
}
