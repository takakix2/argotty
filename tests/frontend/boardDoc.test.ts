import { describe, expect, test } from "bun:test";
import { DEFAULT_HEAD, boardMarkdownFor, emptyMine, paneMarker, parseBoard, slotOf, syncBoard } from "../../src/boardDoc";

const doc = `# Board

shared

## ① ~/a <!-- pane:shell-1 -->
- one's notes

## ② ~/b <!-- pane:shell-2 -->
- two's notes
`;

describe("syncBoard", () => {
  test("an empty file gets the head and one section per pane", () => {
    const out = syncBoard("", [{ id: "shell-1", label: "① ~/a" }]);
    expect(out.startsWith(DEFAULT_HEAD)).toBe(true);
    expect(out).toContain("## ① ~/a <!-- pane:shell-1 -->");
  });

  // The header is one comment line not shown on screen (with several lines, board.rs shows the whole comment
  // as text).
  test("the default head is a single-line HTML comment", () => {
    expect(DEFAULT_HEAD.trim().split("\n")).toHaveLength(1);
    expect(DEFAULT_HEAD.trim()).toMatch(/^<!--.*-->$/);
  });

  // An untouched old template is replaced by the new header.
  test("the old template head is replaced by the new one", () => {
    const old = `# Board

Notes shared by every pane go here, above the first section.

Each pane has its own section below. argotty keeps the headings (the pane's number and place) up to date;
write under them. An agent can write in the section marked \`pane:$ARGOTTY_PANE\` in \`$ARGOTTY_BOARD\`.

## ① ~ <!-- pane:shell-1 -->
- kept
`;
    const out = syncBoard(old, [{ id: "shell-1", label: "① ~" }]);
    expect(out).not.toContain("Notes shared by every pane");
    expect(out.startsWith(DEFAULT_HEAD)).toBe(true);
    expect(parseBoard(out).sections[0].body).toContain("- kept");
  });

  // An untouched earlier header (the text from before the CLI) is replaced by the one describing the CLI.
  test("the head from before argotty-board is replaced by the new one", () => {
    const before = `<!-- argotty board: one section per pane below; argotty keeps the headings. An agent writes in the section marked pane:$ARGOTTY_PANE in $ARGOTTY_BOARD. -->

## ① ~ <!-- pane:shell-1 -->
- kept
`;
    const out = syncBoard(before, [{ id: "shell-1", label: "① ~" }]);
    expect(out.startsWith(DEFAULT_HEAD)).toBe(true);
    expect(DEFAULT_HEAD).toContain("argotty-board set");
    expect(parseBoard(out).sections[0].body).toContain("- kept");
  });

  // An edited header is left alone.
  test("a head someone edited is left alone", () => {
    const out = syncBoard(doc, [
      { id: "shell-1", label: "① ~/a" },
      { id: "shell-2", label: "② ~/b" },
    ]);
    expect(parseBoard(out).head).toContain("shared");
  });

  test("nothing changes when the headings already match", () => {
    const out = syncBoard(doc, [
      { id: "shell-1", label: "① ~/a" },
      { id: "shell-2", label: "② ~/b" },
    ]);
    expect(out).toBe(doc);
  });

  // The core of this form: closing (1) and promoting (2) to (1) keeps the content in the section marked for it.
  test("renumbering moves the heading, not the notes", () => {
    const out = syncBoard(doc, [{ id: "shell-2", label: "① ~/b" }]);
    const b = parseBoard(out);
    const two = b.sections.find((s) => s.id === "shell-2")!;
    expect(two.title).toBe("① ~/b");
    expect(two.body).toContain("two's notes");
  });

  // A closed pane's content is not deleted: it is marked and moved down.
  test("a closed pane's section is kept, marked and moved down", () => {
    const out = syncBoard(doc, [{ id: "shell-2", label: "① ~/b" }]);
    const b = parseBoard(out);
    expect(b.sections.map((s) => s.id)).toEqual(["shell-2", "shell-1"]);
    const one = b.sections[1];
    expect(one.closed).toBe(true);
    expect(one.title).toBe("✕ ~/a");
    expect(one.body).toContain("one's notes");
  });

  test("a closed section drops the i/n number too", () => {
    const d = `## 1/2 ~/a <!-- pane:shell-1 -->\n- x\n## 2/2 ~/b <!-- pane:shell-2 -->\n- y\n`;
    const out = syncBoard(d, [{ id: "shell-2", label: "1/1 ~/b" }]);
    expect(parseBoard(out).sections.find((s) => s.id === "shell-1")!.title).toBe("✕ ~/a");
  });

  // Ids can be reused (a launch without saved state): do not attach a new pane to a closed section.
  test("a closed section is never reattached to a new pane with the same id", () => {
    const closed = syncBoard(doc, [{ id: "shell-2", label: "① ~/b" }]);
    const reused = syncBoard(closed, [
      { id: "shell-2", label: "① ~/b" },
      { id: "shell-1", label: "② ~/c" },
    ]);
    const b = parseBoard(reused);
    const fresh = b.sections.find((s) => s.id === "shell-1" && !s.closed)!;
    expect(fresh.body).not.toContain("one's notes");
    expect(b.sections.find((s) => s.id === "shell-1" && s.closed)!.body).toContain("one's notes");
  });

  test("the shared head and every body are kept as they are", () => {
    const out = syncBoard(doc, [
      { id: "shell-1", label: "① ~/x" },
      { id: "shell-2", label: "② ~/y" },
    ]);
    expect(out).toContain("shared");
    expect(out).toContain("- one's notes");
    expect(out).toContain("- two's notes");
  });

  test("no panes (still starting up): leave the file alone", () => {
    expect(syncBoard(doc, [])).toBe(doc);
  });
});

describe("boardMarkdownFor", () => {
  test("the head and that pane's section", () => {
    const md = boardMarkdownFor(doc, "shell-2");
    expect(md).toContain("shared");
    expect(md).toContain("two's notes");
    expect(md).not.toContain("one's notes");
  });
  // Headings (argotty's marks) are not shown: the body is only what agents wrote.
  test("the section heading argotty writes is not shown", () => {
    const md = boardMarkdownFor(doc, "shell-2");
    expect(md).not.toContain("② ~/b");
    expect(md).not.toContain("pane:shell-2");
  });
  test("a closed section is not shown", () => {
    const closed = syncBoard(doc, [{ id: "shell-2", label: "① ~/b" }]);
    expect(boardMarkdownFor(closed, "shell-1")).not.toContain("one's notes");
  });
});

// Several argotty instances can run at once. Pane ids are unique only within a process, so each launch takes
// a seat.
describe("two instances share one board", () => {
  const a = [
    { id: paneMarker("shell-1", 1), label: "1/2 ~/a" },
    { id: paneMarker("shell-2", 1), label: "2/2 ~/a2" },
  ];
  const b = [{ id: paneMarker("shell-1", 2), label: "1/1 ~/b" }];

  test("markers: slot 1 keeps the old form, later slots add @k", () => {
    expect(paneMarker("shell-3", 1)).toBe("shell-3");
    expect(paneMarker("shell-3", 2)).toBe("shell-3@2");
    expect(slotOf("shell-3")).toBe(1);
    expect(slotOf("shell-3@2")).toBe(2);
  });

  // The core of multiple instances: alternate writes settle on the same text and do not grow.
  test("taking turns settles on one text and does not grow", () => {
    let text = "";
    const seen: string[] = [];
    for (let i = 0; i < 20; i++) {
      text = syncBoard(text, a, 1);
      text = syncBoard(text, b, 2);
      seen.push(text);
    }
    expect(seen[19]).toBe(seen[1]);
    const ids = parseBoard(text).sections.map((s) => `${s.id}${s.closed ? " closed" : ""}`);
    expect(ids).toEqual(["shell-1", "shell-2", "shell-1@2"]);
  });

  test("an instance never touches another slot's section", () => {
    let text = syncBoard("", a, 1);
    text = syncBoard(text, b, 2);
    const withNotes = text.replace("<!-- pane:shell-2 -->\n", "<!-- pane:shell-2 -->\n- a's notes\n");
    expect(withNotes).toContain("- a's notes"); // the replacement took (otherwise what follows is vacuously true)
    const out = syncBoard(withNotes, b, 2);
    expect(out).toBe(withNotes);
    expect(parseBoard(out).sections.filter((x) => slotOf(x.id) === 1).every((x) => !x.closed)).toBe(true);
  });

  // The section of a crashed launch is cleared by the next launch that takes the seat.
  test("the next owner of a slot closes what the dead instance left", () => {
    let text = syncBoard("", a, 1);
    text = syncBoard(text, b, 2);
    const restarted = syncBoard(text, [{ id: paneMarker("shell-5", 2), label: "1/1 ~/c" }], 2);
    const s = parseBoard(restarted).sections;
    expect(s.find((x) => x.id === "shell-1@2")!.closed).toBe(true);
    expect(s.filter((x) => !x.closed).map((x) => x.id)).toEqual(["shell-1", "shell-2", "shell-5@2"]);
  });
});

describe("emptyMine — a launch starts with its own sections empty", () => {
  const many = `# Board

shared

## 1/2 ~/a <!-- pane:shell-1 -->
- yesterday's notes

## 2/2 ~/b <!-- pane:shell-2 -->

## 1/1 ~/c <!-- pane:shell-1@2 -->
- the other launch is still working

## ✕ ~/old <!-- pane:shell-3 closed -->
- a closed pane's last words
`;

  test("empties this slot's open sections and nothing else", () => {
    const s = parseBoard(emptyMine(many, 1)).sections;
    expect(s.find((x) => x.id === "shell-1")!.body.trim()).toBe("");
    expect(s.find((x) => x.id === "shell-1@2")!.body).toContain("the other launch is still working");
    expect(s.find((x) => x.id === "shell-3")!.body).toContain("a closed pane's last words");
    expect(parseBoard(emptyMine(many, 1)).head).toBe(parseBoard(many).head);
  });

  test("the other slot empties only its own", () => {
    const s = parseBoard(emptyMine(many, 2)).sections;
    expect(s.find((x) => x.id === "shell-1@2")!.body.trim()).toBe("");
    expect(s.find((x) => x.id === "shell-1")!.body).toContain("yesterday's notes");
  });

  test("nothing to empty returns the same text (no write)", () => {
    const once = emptyMine(many, 1);
    expect(emptyMine(once, 1)).toBe(once);
    expect(emptyMine("", 1)).toBe("");
  });
});
