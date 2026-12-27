import { writeToTransport } from "./transportWrite";
import type { ShellSession } from "./session";

/** Sends typed and pasted bytes to the PTY unchanged.
 *
 *  Line editing, Ctrl and the arrows belong to the shell inside the PTY, so nothing is interpreted here.
 *  Standard shortcuts such as copy and paste are taken first by `shortcuts.ts` (capture phase). */
export function installTerminalInputHandlers(session: ShellSession): void {
  session.terminal.onData((data: string) => {
    writeToTransport(session, data).catch((e) => {
      console.error("[term] pty write failed:", e);
    });
  });
}
