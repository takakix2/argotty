// searchAcross.ts: search across line seams (the fallback for `search.ts`; pure).
//
// A TUI wraps at the terminal width by inserting its own line breaks, so one sentence becomes
// separate lines. `@xterm/addon-search` only searches within a line (and the terminal's own
// wrapping), so a sentence spanning a seam finds nothing.
// Only when the addon finds nothing, this joins lines with `\n` and allows a seam (with the
// indentation around it) between any two characters. A space matches a space, an NBSP or a seam.
// Any adjacent lines can join, so it may match across unrelated lines; hence the fallback only.

/** One line: characters, their columns (left column for wide ones), widths (2 for wide), and whether it
 *  continues the terminal's own wrap. */
export type Row = { chars: string[]; cols: number[]; widths: number[]; wrapped: boolean };
export type Hit = { row: number; col: number; endRow: number; endCol: number; spans: Span[] };
/** Where to paint: per line, the column range of matched characters (not the seam indentation or trailing
 *  blanks). */
export type Span = { row: number; from: number; to: number };

const SPACE = "[ \\u00a0]";
const SEAM = `${SPACE}*\\n${SPACE}*`;

function literal(c: string): string {
  return c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/** A regex that may cross seams (used with the `u` flag). */
export function acrossPattern(term: string): string {
  const parts: string[] = [];
  for (const c of term.trim()) {
    if (c === " " || c === " ") {
      if (parts[parts.length - 1] !== "SPACE") parts.push("SPACE");
    } else parts.push(c);
  }
  return parts
    .map((p, i) => {
      if (p === "SPACE") return `(?:${SPACE}|${SEAM})+`;
      const next = parts[i + 1];
      // Allow a seam between characters too (not only at spaces): Japanese wraps without spaces.
      return next === undefined || next === "SPACE" ? literal(p) : `${literal(p)}(?:${SEAM})?`;
    })
    .join("");
}

/** All hits in the rows (start row/column and end row/column, the end being just right of the last character). */
export function findAcross(rows: Row[], term: string, max = 1000): Hit[] {
  if (!term.trim()) return [];
  let text = "";
  const at: { row: number; col: number; width: number }[] = [];
  rows.forEach((r, i) => {
    if (i > 0 && !r.wrapped) {
      text += "\n";
      at.push({ row: i, col: 0, width: 0 });
    }
    // Trailing blanks are treated as part of the seam, so drop them (TUIs pad lines with spaces).
    let end = r.chars.length;
    while (end > 0 && r.chars[end - 1] === " ") end--;
    for (let k = 0; k < end; k++) {
      text += r.chars[k];
      for (let u = 0; u < r.chars[k].length; u++) at.push({ row: i, col: r.cols[k], width: r.widths[k] });
    }
  });
  const re = new RegExp(acrossPattern(term), "giu");
  const hits: Hit[] = [];
  for (const m of text.matchAll(re)) {
    if (m.index === undefined || m[0].length === 0) continue;
    const first = at[m.index];
    const lastIndex = m.index + m[0].length - 1;
    const last = at[lastIndex];
    const spans: Span[] = [];
    for (let i = m.index; i <= lastIndex; i++) {
      const a = at[i];
      if (a.width === 0 || text[i] === " " || text[i] === " ") continue;
      const s = spans[spans.length - 1];
      if (s && s.row === a.row) s.to = Math.max(s.to, a.col + a.width);
      else spans.push({ row: a.row, from: a.col, to: a.col + a.width });
    }
    hits.push({ row: first.row, col: first.col, endRow: last.row, endCol: last.col + last.width, spans });
    if (hits.length >= max) break;
  }
  return hits;
}
