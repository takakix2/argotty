// cwdHelp.ts — Settings → Help: the lines that make a shell say where it is, each with a Copy button.
//
// The repository is not where people who install Argotty read, so the README alone does not reach them;
// this ships with the app. The Copy button is the board's (`boardCopy.ts`): the trailing newline is left
// out, so pasting never runs anything.

import { addCopyButtons, handleCopyClick } from "./boardCopy";
import { CWD_SNIPPETS } from "./cwdSnippets";

/** Fill `#cwd-help-snippets`. Once, at init; the text is our own constants. */
export function populateCwdHelp(): void {
  const host = document.getElementById("cwd-help-snippets");
  if (!host) return;
  host.replaceChildren();
  // The label is not shown: the hint above already names the shell and the file.
  for (const snippet of CWD_SNIPPETS) {
    const pre = document.createElement("pre");
    pre.className = "help-snippet";
    const code = document.createElement("code");
    code.textContent = snippet.code;
    pre.appendChild(code);
    host.append(pre);
  }
  addCopyButtons(host);
  host.addEventListener("click", (e) => {
    handleCopyClick(e.target);
  });
}
