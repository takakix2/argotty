// Pure functions that build the "where am I" text of the footer.
//
// Why separate: the assembly lives in `updateFooter` in `panes.ts`, which holds the DOM and xterm and cannot
// be tested, while these rules change often. As pure functions, tests call them directly.
//
// ## Separator
//
// ` · ` sets off "what is running there": the running program (`vim` and the like) after the shell name.

/**
 * The name of the shell started in a PTY pane (`/bin/bash` → `bash`, `powershell.exe` → `powershell`),
 * or `pty` if unknown.
 *
 * Every pane is a PTY, so showing `pty` would distinguish nothing. `pty_open` returns the name (Rust resolves
 * `$SHELL`; the frontend does not know it). This is the shell that was started: typing `zsh` inside still
 * shows `bash` (what runs inside is named by the terminal title, after ` · `).
 */
export function shellLabel(program: string | null | undefined): string {
  const base = (program ?? "").trim().split(/[\\/]/).pop() ?? "";
  const name = base.replace(/\.exe$/i, "");
  return name || "pty";
}

/**
 * What is running now in a PTY pane (listed after the shell name with ` · `), or an empty string.
 *
 * 1. The terminal title (`programTitle`) if any: programs that name themselves, such as claude, come first
 *    (claude runs on Node, so the foreground process name alone may be `node`).
 * 2. Otherwise the process in the foreground of the PTY (`foreground_name` in `pty.rs`), only when it differs
 *    from the started shell (zsh, for one, sets no title).
 */
export function ptyRunning(
  shell: string,
  foreground: string | null | undefined,
  title: string | null | undefined,
): string {
  const t = programTitle(title);
  if (t) return t;
  const fg = foreground?.trim() ?? "";
  return fg && fg !== shell ? fg : "";
}

/**
 * The part of the terminal title (OSC 0/2) that names what runs in this pane, or an empty string.
 *
 * Titles starting with `user@host…` are taken to be the idle shell's PS1 title and dropped (the location is
 * already shown by the kind).
 *
 * The footer and the pane headers use this one function: a rule written twice gets fixed in only one place.
 */
export function programTitle(title: string | null | undefined): string {
  const t = title?.trim() ?? "";
  if (!t) return "";
  if (/^[\w.-]+@[\w.-]+/.test(t)) return "";
  return isConsoleDefaultTitle(t) ? "" : t;
}

/**
 * The default title of a Windows console: only the absolute path of the first executable
 * (`C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe`). Nobody chose it, so it is dropped like a PS1
 * title; what is running is told by the foreground process (`ptyRunning`).
 * A title with something after it, such as `C:\WINDOWS\system32\cmd.exe - python`, is kept (that one does say
 * something).
 */
function isConsoleDefaultTitle(t: string): boolean {
  return /^[A-Za-z]:\\[^"<>|]*\.exe$/i.test(t);
}

/**
 * The pane header text: number plus (title if any, otherwise kind).
 *
 * - The number plays the role of tmux's `#{pane_index}` (the `i` of the footer's `i/n`).
 * - The title is the name that programs such as claude send with OSC 2. claude sends its automatic session name
 *   only there, so the terminal side is the only place to tell them apart.
 * - Without a title (plain shells set none) the kind (`bash`, `zsh`, …) is used: numbers alone would give a row
 *   of empty headers.
 */
export function paneHeaderLabel(index: number, kind: string, title?: string | null): string {
  const shown = programTitle(title) || kind;
  return shown ? `${index}  ${shown}` : `${index}`;
}

/**
 * The git tag in the footer: `main ↑2 ↓1 ●3 ?1`. Empty outside a repository (`null`).
 *
 * - Name: the branch. Detached: the first 7 characters of the commit; before the first commit, the name only.
 *   The branch glyph is not added here: `paneFooter.ts` draws it in front with the bundled Nerd Font, whose
 *   shape does not vary by OS.
 * - `↑N ↓N`: commits ahead of / behind the upstream (omitted at 0 and without an upstream).
 * - `●N`: changed files (staged, unstaged, conflicted). `?N`: untracked files.
 * Only the shape of the type is taken (`gitStatus.ts` pulls in Tauri, so it is not imported, and tests load
 * this alone).
 */
export function gitLabel(
  s: {
    branch: string | null;
    oid: string | null;
    ahead: number | null;
    behind: number | null;
    changed: number;
    untracked: number;
  } | null | undefined,
): string {
  if (!s) return "";
  const name = s.branch ?? s.oid ?? "";
  const parts = name ? [name] : [];
  if (s.ahead) parts.push(`↑${s.ahead}`);
  if (s.behind) parts.push(`↓${s.behind}`);
  if (s.changed) parts.push(`●${s.changed}`);
  if (s.untracked) parts.push(`?${s.untracked}`);
  return parts.join(" ");
}
