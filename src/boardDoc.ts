/**
 * Pure functions that split `~/.argo/BOARD.md` into sections and align the headings with the current panes
 * (`board.ts`, `src-tauri/src/board.rs`).
 *
 * ```markdown
 * <!-- argotty board: … -->                  ← head, shared by every pane (a comment by default)
 * ## ② ~/dev/argotty <!-- pane:shell-3 -->   ← a pane's section: argotty keeps the heading, others write the body
 * ## ✕ ~/dev/old <!-- pane:shell-1 closed --> ← a closed pane's section, moved down and kept
 * ```
 *
 * Sections are tied to panes by the marker, not the number, which shifts as panes close. A closed section
 * is never reattached, since ids are reused after a start without saved state. Bodies are never changed.
 */

export interface Section {
  id: string;
  closed: boolean;
  /** Visible part of the heading (without the marker and the `## `). */
  title: string;
  /** From the line after the heading up to the next section (as is). */
  body: string;
}

export interface ParsedBoard {
  head: string;
  sections: Section[];
}

/** Current panes (ordered by tab, then pane). `label` is the visible part, such as `② ~/dev/argotty`. */
export interface LivePane {
  id: string;
  label: string;
}

const HEADING = /^## (.*?)\s*<!--\s*pane:(\S+?)(\s+closed)?\s*-->\s*$/;

/**
 * Head of a new board: nothing on screen (a one-line HTML comment; `board.rs` does not render comments).
 * The note for agents is visible only to those who open the file. Keep it on one line: pulldown-cmark passes a
 * multi-line comment line by line, so `board.rs`'s "starts with `<!--`, ends with `-->`" test misses it and it
 * would be shown as text.
 */
export const DEFAULT_HEAD = `<!-- argotty board: one section per pane below; argotty keeps the headings. Write in your own pane's section with argotty-board, not by editing this file: \`argotty-board set\` replaces it with stdin (state, not a log), \`get\` prints it, \`clear\` empties it. A command for the person to run goes in a \`\`\`sh block; the board gives it a Copy button. -->
`;

/** Former templates (their text showed on screen). A head identical to one of these was never edited, so it
 *  is replaced with the new one. */
const LEGACY_HEADS = [
  // A form written when agents edited the file directly (before `argotty-board`).
  `<!-- argotty board: one section per pane below; argotty keeps the headings. An agent writes in the section marked pane:$ARGOTTY_PANE in $ARGOTTY_BOARD. -->`,
  `# Board

Notes shared by every pane go here, above the first section.

Each pane has its own section below. argotty keeps the headings (the pane's number and place) up to date;
write under them. An agent can write in the section marked \`pane:$ARGOTTY_PANE\` in \`$ARGOTTY_BOARD\`.
`,
].map((h) => h.trim());

function upgradeHead(head: string): string {
  return LEGACY_HEADS.includes(head.trim()) ? DEFAULT_HEAD : head;
}

/** Section marker: instance slot 1 is `shell-N`, slot 2 onward `shell-N@k` (same rule as `pane_marker` in
 *  `board.rs`). */
export function paneMarker(sessionId: string, slot: number): string {
  return slot <= 1 ? sessionId : `${sessionId}@${slot}`;
}

/** Which instance slot a marker belongs to (slot 1 without `@k`). */
export function slotOf(marker: string): number {
  const m = /@(\d+)$/.exec(marker);
  return m ? Number(m[1]) : 1;
}

export function parseBoard(text: string): ParsedBoard {
  const lines = text.split("\n");
  const head: string[] = [];
  const sections: Section[] = [];
  let cur: Section | null = null;
  let body: string[] = [];
  const flush = (): void => {
    if (cur) {
      cur.body = body.join("\n");
      sections.push(cur);
    }
  };
  for (const line of lines) {
    const m = HEADING.exec(line);
    if (m) {
      flush();
      cur = { id: m[2], closed: !!m[3], title: m[1], body: "" };
      body = [];
    } else if (cur) {
      body.push(line);
    } else {
      head.push(line);
    }
  }
  flush();
  return { head: head.join("\n"), sections };
}

function headingOf(s: Section): string {
  return `## ${s.title} <!-- pane:${s.id}${s.closed ? " closed" : ""} -->`;
}

export function printBoard(b: ParsedBoard): string {
  const parts = [b.head];
  for (const s of b.sections) parts.push(`${headingOf(s)}\n${s.body}`);
  let out = parts.join("\n");
  if (!out.endsWith("\n")) out += "\n";
  return out;
}

/** Heading of a closed section: replace the leading number (`2/3`, `Shell N 2/3`, or the older circled digits
 *  / `#n`) with `✕`. */
function closedTitle(title: string): string {
  const rest = title.replace(/^(Shell \d+ )?(\d+\/\d+|[①-⑳]|#\d+)\s*/, "").replace(/^✕\s*/, "");
  return rest ? `✕ ${rest}` : "✕";
}

/**
 * Return the text with headings aligned to the current panes (the same text if nothing changes). Does nothing
 * when `panes` is empty (e.g. during startup).
 *
 * Only sections of its own slot (`slot`) are touched: several argotty instances run at once and pane ids are
 * unique only within a process. Closing other slots' sections as "gone" made the other instance add new ones, which
 * this one closed again, growing without end.
 * The order is the same whichever instance writes (otherwise they fight over reordering): open sections by slot
 * number (pane order within own slot, file order within others), then own sections just closed, then previously
 * closed ones (file order).
 */
export function syncBoard(text: string, panes: LivePane[], slot = 1): string {
  if (panes.length === 0) return text;
  const b = parseBoard(text.trim() === "" ? DEFAULT_HEAD : text);
  const mine = (s: Section): boolean => slotOf(s.id) === slot;
  const open = new Map(b.sections.filter((s) => !s.closed && mine(s)).map((s) => [s.id, s]));
  const live = new Set(panes.map((p) => p.id));
  const groups = new Map<number, Section[]>();
  groups.set(
    slot,
    panes.map((p) => {
      const s = open.get(p.id);
      return s ? { ...s, title: p.label } : { id: p.id, closed: false, title: p.label, body: "\n" };
    }),
  );
  for (const s of b.sections) {
    if (s.closed || mine(s)) continue;
    const k = slotOf(s.id);
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const openSections = [...groups.keys()].sort((x, y) => x - y).flatMap((k) => groups.get(k) ?? []);
  // Own open sections that are no longer live get closed (newly closed ones above previously closed ones).
  const newlyClosed = b.sections
    .filter((s) => !s.closed && mine(s) && !live.has(s.id))
    .map((s) => ({ ...s, closed: true, title: closedTitle(s.title) }));
  const alreadyClosed = b.sections.filter((s) => s.closed);
  const next = printBoard({ head: upgradeHead(b.head), sections: [...openSections, ...newlyClosed, ...alreadyClosed] });
  return next === (text.endsWith("\n") ? text : `${text}\n`) ? text : next;
}

/**
 * The Markdown the board shows: the head and only the body of that pane's section. The section heading (the
 * marker argotty writes) is not shown; the sidebar title says which pane, and the body is only what the agent
 * wrote.
 */
export function boardMarkdownFor(text: string, id: string): string {
  const b = parseBoard(text);
  const s = b.sections.find((x) => x.id === id && !x.closed);
  return s ? `${b.head}\n${s.body}` : b.head;
}

/**
 * At startup, empty the open sections of its own slot: like vim's intro, a freshly started board begins empty and
 * shows the intro and tips while empty (`boardIntro.ts`).
 *
 * Restoring a workspace brings back the same pane ids (`shell-1`), so the previous run's content would reattach.
 * Only the bodies of open sections in its own slot (`slot`) are touched: not sections of other running
 * instances, closed sections or the head. Returns the same text if nothing changes.
 */
export function emptyMine(text: string, slot: number): string {
  if (text.trim() === "") return text;
  const b = parseBoard(text);
  let changed = false;
  const sections = b.sections.map((s) => {
    if (s.closed || slotOf(s.id) !== slot || s.body.trim() === "") return s;
    changed = true;
    return { ...s, body: "\n" };
  });
  return changed ? printBoard({ head: b.head, sections }) : text;
}
