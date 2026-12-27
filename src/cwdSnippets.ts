/**
 * The lines a person adds to their own shell so that it says where it is (`reportedCwd.ts` is the
 * receiving side). Only PowerShell: the help is for Windows, where the directory cannot be read from the
 * process. Shown in Settings → Help with a Copy button, and repeated in the README —
 * `tests/frontend/cwdSnippets.test.ts` holds the two to the same text.
 *
 * Argotty never runs these or puts them anywhere: they are text to copy.
 *
 * Pure (no Tauri, no DOM), so the tests read it directly.
 */

export interface CwdSnippet {
  /** The shell, and the file the line goes in. A name of a place: the same in every language. */
  label: string;
  /** One line, so pasting it into a pane to try it out works as well as putting it in the file. */
  code: string;
}

export const CWD_SNIPPETS: CwdSnippet[] = [
  {
    // 5.1 and 7 (pwsh) each read their own $PROFILE: switching the shell needs the line again.
    label: "PowerShell — $PROFILE",
    // OSC 9;9, the form Windows Terminal documents. Only for a filesystem location (not `HKLM:` and such).
    code: 'function prompt { $loc = $executionContext.SessionState.Path.CurrentLocation; $osc = if ($loc.Provider.Name -eq "FileSystem") { "$([char]27)]9;9;`"$($loc.ProviderPath)`"$([char]27)\\" }; "${osc}PS $loc$(\'>\' * ($nestedPromptLevel + 1)) " }',
  },
];
