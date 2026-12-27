// Shared fixtures of the board format (`tests/fixtures/board/`); the tests in `src-tauri/src/board_doc.rs`
// read the same files.
//
// Section parsing has two implementations: TypeScript (`boardDoc.ts`, header upkeep) and Rust (`board_doc.rs`, the
// `argotty-board` CLI). A fix reaches only one of them, so the answers live in files read by both: changing the
// format on one side turns the other red.
//   parse/<name>.md + .json  the parsed result (`roundTrips: false` skips the write-back check on the Rust side)
//   set/<name>.json          TS reads the `after` written by Rust and must see the same body as `get`
//   default-head.md          the header of a new board
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { DEFAULT_HEAD, parseBoard } from "../../src/boardDoc";

const DIR = join(import.meta.dir, "..", "fixtures", "board");

function names(kind: string, ext: string): string[] {
  const found = readdirSync(join(DIR, kind))
    .filter((f) => f.endsWith(ext))
    .map((f) => f.slice(0, -ext.length))
    .sort();
  // Zero files must not pass (it looks the same as not reading them).
  expect(found.length).toBeGreaterThan(0);
  return found;
}

describe("shared board fixtures", () => {
  test("parseBoard gives the answers in parse/", () => {
    for (const name of names("parse", ".md")) {
      const text = readFileSync(join(DIR, "parse", `${name}.md`), "utf8");
      const { roundTrips: _flag, ...expected } = JSON.parse(readFileSync(join(DIR, "parse", `${name}.json`), "utf8"));
      expect({ name, ...parseBoard(text) }).toEqual({ name, ...expected });
    }
  });

  test("what the Rust side writes reads back as the same section here", () => {
    for (const name of names("set", ".json")) {
      const c = JSON.parse(readFileSync(join(DIR, "set", `${name}.json`), "utf8"));
      if (c.error) continue;
      const s = parseBoard(c.after).sections.find((x) => x.id === c.id && !x.closed);
      const body = (s?.body ?? "").replace(/^\n+|\n+$/g, "");
      expect({ name, get: body ? `${body}\n` : "" }).toEqual({ name, get: c.get });
    }
  });

  test("DEFAULT_HEAD is the shared one", () => {
    expect(DEFAULT_HEAD).toBe(readFileSync(join(DIR, "default-head.md"), "utf8"));
  });
});
