/**
 * Where a pane's shell says it is: the receiving side of OSC 7 and OSC 9;9.
 *
 * On macOS and Linux the directory is read from the shell's process (`pty.rs`). Windows does not allow
 * that, so a shell can report it instead, for the tab label and for `newTabCwd = inherit`:
 *
 * - OSC 7 `ESC ] 7 ; file://host/path ST`: fish sends it on its own.
 * - OSC 9;9 `ESC ] 9 ; 9 ; "C:\path" ST`: what Windows Terminal documents for PowerShell and cmd.
 *
 * Argotty only listens; adding the sending line is up to the person (see the README).
 *
 * The text comes from the pane's output, so anything printed can send it. It ends up in the tab and in a
 * heading of `BOARD.md`, so [`acceptable`] refuses line breaks and comment marks.
 *
 * Pure (no Tauri, no xterm), for the tests.
 */

const MAX_LENGTH = 4096;

/** An absolute path with nothing in it that could break out of a tab label or a board heading. */
function acceptable(path: string): string | null {
  if (!path || path.length > MAX_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(path)) return null;
  if (path.includes("<!--") || path.includes("-->")) return null;
  const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
  return absolute ? path : null;
}

/** `/C:/Users/x` (how a drive path looks inside a file URL) and `C:/Users/x` → `C:\Users\x`. */
function nativeDrivePath(path: string): string {
  const drive = /^\/?([A-Za-z]:)(\/.*)?$/.exec(path);
  if (!drive) return path;
  return `${drive[1]}${(drive[2] ?? "/").replace(/\//g, "\\")}`;
}

/**
 * The payload of OSC 7 (what follows `7;`) → the path, or `null` when it is not a usable `file://` URL.
 * The host is not checked: a pane has no other way to tell a remote shell's directory from a local one.
 */
export function cwdFromOsc7(data: string): string | null {
  if (!data.startsWith("file://")) return null;
  const rest = data.slice("file://".length);
  const slash = rest.indexOf("/");
  if (slash < 0) return null;
  const raw = rest.slice(slash);
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    // A snippet that prints `$PWD` without encoding it, in a directory whose name has a bare `%`.
    path = raw;
  }
  return acceptable(nativeDrivePath(path));
}

/**
 * The payload of OSC 9 (what follows `9;`) → the path when it is the `9;<path>` form, else `null`
 * (OSC 9 carries other things too: `9;4` is progress, a bare `9;text` is a notification).
 */
export function cwdFromOsc9(data: string): string | null {
  if (!data.startsWith("9;")) return null;
  let path = data.slice(2);
  if (path.length >= 2 && path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  return acceptable(nativeDrivePath(path));
}
