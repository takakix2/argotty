/**
 * Decides only what a new pane starts.
 *
 * It lives outside `ptySession.ts` to stay pure: that module pulls in Tauri and is awkward to test.
 *
 * On Windows, when `shell` is `undefined`, `default_shell` in `pty.rs` starts `powershell.exe`
 * (Windows PowerShell 5.1, not `pwsh` 7). To use `pwsh`, name it in the settings.
 */

/**
 * The shell to start on the PTY. With `undefined`, the Rust side (`default_shell` in `pty.rs`) resolves
 * `$SHELL`.
 *
 * @param configured `settings.defaultShell` (empty string when unset)
 */
export function chooseDefaultShell(configured: string): string | undefined {
  const raw = configured.trim();

  // Empty means `$SHELL`; "login" and "$SHELL" mean the same.
  // Only macOS starts a login shell (`launch_command_for` in `pty.rs`); the name "login" does not make it one
  // on other systems.
  if (raw === "" || raw === "login" || raw === "$SHELL") return undefined;

  // Otherwise the name or absolute path as written.
  return raw;
}
