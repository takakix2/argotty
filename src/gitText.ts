// gitText.ts: reading the text of the board's changes / log / issues views (`boardGit.ts`).
// Imports nothing (read on its own by `tests/frontend/gitText.test.ts`).

export type DiffLineKind = "add" | "del" | "hunk" | "meta" | "";

/** The kind of one diff line (`git diff` / `git show`). Only colours it; the content stays text. */
export function diffLineKind(line: string): DiffLineKind {
  if (line.startsWith("+++ ") || line.startsWith("--- ")) return "meta";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  if (/^(diff --git |index |new file mode|deleted file mode|similarity index|rename (from|to) |Binary files |commit [0-9a-f]{7,}|Author: |Date: )/.test(line)) {
    return "meta";
  }
  return "";
}

/** Count of issues: lines starting with a number (with or without `#`), the form of `gh issue list` and similar. */
export function issueCount(text: string): number {
  return text.split("\n").filter((l) => /^\s*#?\d+\b/.test(l)).length;
}

/** Splits one issue list line into leading space / number / rest (to make the number clickable,
 *  `boardGit.ts`). `null` if not a number line. */
export function issueLineParts(line: string): { lead: string; label: string; number: number; rest: string } | null {
  const m = /^(\s*)(#?(\d+))\b(.*)$/.exec(line);
  if (!m) return null;
  const number = Number(m[3]);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  return { lead: m[1], label: m[2], number, rest: m[4] };
}
