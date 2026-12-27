// fileDrop.ts: dropping a file on the window puts its path into the pane under it, so that the program
// there (Claude Code, say) can read the file.
//
// The path goes in the same way as a paste (`terminal.paste()`, so bracketed paste applies), with no Enter,
// quoted for the shell in that pane: backslashes for POSIX shells, quotes for PowerShell and cmd. A path
// containing control characters is not inserted, since a newline would act as Enter or break the path.
//
// Tauri takes over OS drops (`dragDropEnabled`), so they arrive through `onDragDropEvent`, not HTML5.

/** Whether the place a drop would go to is outlined after a drag event.
 *  Not after `enter` alone: on Linux it waits for the list of files, and when the pointer has left the window
 *  by then,
 *  `enter` still comes but no `leave` after it, so the outline would stay. `over` comes only while the
 *  pointer moves over the window, and `leave` or `drop` follows it. */
export const isOutlined = (type: "enter" | "over" | "drop" | "leave"): boolean => type === "over";

export type QuoteStyle = "posix" | "powershell" | "cmd";

/** Picks the quoting style from the shell started in the pane (`ptyShell`, e.g. `/bin/bash` or `C:\…\pwsh.exe`).
 *  If unknown, the OS's default shell style (PowerShell on Windows, POSIX elsewhere). */
export function quoteStyleFor(ptyShell: string | undefined, windows: boolean): QuoteStyle {
  const base = (ptyShell ?? "").split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, "") ?? "";
  if (base === "pwsh" || base === "powershell") return "powershell";
  if (base === "cmd") return "cmd";
  if (base) return "posix";
  return windows ? "powershell" : "posix";
}

// ASCII symbols that mean something to a POSIX shell (and whitespace). Non-ASCII is not escaped: to the shell
// it is an ordinary character, and `\` before it might not be undone by the program reading the path.
const POSIX_SPECIAL = /[\s\\'"`$!#&*?;|<>()[\]{}~^]/g;
const POWERSHELL_SPECIAL = /[\s'"`$#&;|<>(){}@,]/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Quotes one path. `null` (do not insert) if it contains a control character. */
export function quotePath(path: string, style: QuoteStyle): string | null {
  if (!path || CONTROL.test(path)) return null;
  switch (style) {
    case "posix":
      return path.replace(POSIX_SPECIAL, (c) => `\\${c}`);
    case "powershell":
      return POWERSHELL_SPECIAL.test(path) ? `'${path.replace(/'/g, "''")}'` : path;
    case "cmd":
      // Windows file names cannot contain `"`, so quoting is enough.
      return /[\s&()^|<>%!,;=]/.test(path) ? `"${path}"` : path;
  }
}

/** Turns the dropped paths into one string for the pane (space-separated, with a trailing space so that a
 *  second drop does not stick to the next word). Paths that cannot be inserted go to `skipped`. */
export function dropText(paths: string[], style: QuoteStyle): { text: string; skipped: string[] } {
  const parts: string[] = [];
  const skipped: string[] = [];
  for (const p of paths) {
    const q = quotePath(p, style);
    if (q === null) skipped.push(p);
    else parts.push(q);
  }
  return { text: parts.length ? `${parts.join(" ")} ` : "", skipped };
}
