// spaceCommands.ts: extracts "commands" from a space note (Markdown). No side effects.
//
// A command is a fence naming a shell language (```sh / bash / zsh / fish / shell / console / powershell /
// pwsh / cmd) or naming no language. Other languages (```ts and the like) are sample code, not something to
// type, so they are left out. Picking one puts it at the prompt (the same path as paste, without Enter),
// so trailing newlines are dropped.
// Not wired to the UI at present: clicking a note only inserts its path.

const SHELLS = new Set(["", "sh", "bash", "zsh", "fish", "shell", "console", "powershell", "pwsh", "ps1", "cmd", "bat", "nu", "hsh"]);

export type SpaceCommand = { lang: string; text: string };

export function commandsIn(markdown: string): SpaceCommand[] {
  const out: SpaceCommand[] = [];
  const lines = markdown.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/.exec(lines[i]);
    if (!open) continue;
    const fence = open[1];
    const lang = open[2].toLowerCase();
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && !new RegExp(`^ {0,3}${fence[0]}{${fence.length},}\\s*$`).test(lines[j])) body.push(lines[j++]);
    i = j;
    if (!SHELLS.has(lang)) continue;
    // `console` samples often start lines with `$ `: take only those lines, without the prefix.
    const text = (lang === "console" ? body.filter((l) => /^\$ /.test(l)).map((l) => l.slice(2)) : body).join("\n").replace(/\s+$/, "");
    if (text) out.push({ lang, text });
  }
  return out;
}
