// How cloud sync decides (`src/syncMerge.ts`): one row of the table at a time.
import { describe, expect, test } from "bun:test";
import {
  conflictName,
  MAX_NAME_CHARS,
  planSync,
  type LocalProfile,
  type RemoteProfile,
  type SyncEntries,
} from "../../src/syncMerge";

const hashOf = (body: string) => `h(${body})`;
const local = (name: string, body: string): LocalProfile => ({ name, body, hash: hashOf(body) });
const remote = (name: string, body: string, rev: number, deleted = false): RemoteProfile => ({
  name,
  body: deleted ? "" : body,
  rev,
  updated_at: 0,
  deleted,
});
const synced = (name: string, body: string, rev: number): SyncEntries => ({
  [name.toLowerCase()]: { name, hash: hashOf(body), rev },
});
const plan = (l: LocalProfile[], r: RemoteProfile[], s: SyncEntries = {}) => planSync(l, r, s, hashOf);

describe("nothing changed", () => {
  test("in step: nothing to do", () => {
    expect(plan([local("Night", "a")], [remote("Night", "a", 3)], synced("Night", "a", 3))).toEqual([]);
  });

  test("an empty account and no profiles: nothing to do", () => {
    expect(plan([], [])).toEqual([]);
  });

  test("an old tombstone this device never held: nothing to do", () => {
    expect(plan([], [remote("Gone", "", 2, true)])).toEqual([]);
  });
});

describe("only this device changed", () => {
  test("a new profile goes up from rev 0", () => {
    expect(plan([local("Night", "a")], [])).toEqual([
      { kind: "upload", name: "Night", body: "a", hash: hashOf("a"), baseRev: 0 },
    ]);
  });

  test("an edit goes up from the rev it was synced at", () => {
    expect(plan([local("Night", "b")], [remote("Night", "a", 3)], synced("Night", "a", 3))).toEqual([
      { kind: "upload", name: "Night", body: "b", hash: hashOf("b"), baseRev: 3 },
    ]);
  });

  test("a delete goes up", () => {
    expect(plan([], [remote("Night", "a", 3)], synced("Night", "a", 3))).toEqual([
      { kind: "deleteRemote", name: "Night", baseRev: 3 },
    ]);
  });

  test("a profile made again after a tombstone goes up from the tombstone's rev", () => {
    expect(plan([local("Night", "x")], [remote("Night", "", 4, true)], synced("Night", "", 4))).toEqual([
      { kind: "upload", name: "Night", body: "x", hash: hashOf("x"), baseRev: 4 },
    ]);
  });
});

describe("only the server changed", () => {
  test("a profile from another device comes down", () => {
    expect(plan([], [remote("Night", "a", 1)])).toEqual([
      { kind: "download", name: "Night", body: "a", hash: hashOf("a"), rev: 1 },
    ]);
  });

  test("an edit from another device comes down", () => {
    expect(plan([local("Night", "a")], [remote("Night", "b", 4)], synced("Night", "a", 3))).toEqual([
      { kind: "download", name: "Night", body: "b", hash: hashOf("b"), rev: 4 },
    ]);
  });

  test("a delete from another device removes it here", () => {
    expect(plan([local("Night", "a")], [remote("Night", "", 4, true)], synced("Night", "a", 3))).toEqual([
      { kind: "removeLocal", name: "Night" },
    ]);
  });

  test("away longer than the tombstones are kept, untouched here: it was deleted, so it goes here too", () => {
    // The server no longer remembers it (tombstone swept, rev 0). The record had it, so it was deleted
    // somewhere, and this copy is untouched.
    expect(plan([local("Night", "a")], [], synced("Night", "a", 3))).toEqual([{ kind: "removeLocal", name: "Night" }]);
  });

  test("away longer than the tombstones are kept, edited here: the edit goes up again", () => {
    expect(plan([local("Night", "b")], [], synced("Night", "a", 3))).toEqual([
      { kind: "upload", name: "Night", body: "b", hash: hashOf("b"), baseRev: 0 },
    ]);
  });
});

describe("both changed", () => {
  test("to the same contents: only the record moves", () => {
    expect(plan([local("Night", "b")], [remote("Night", "b", 4)], synced("Night", "a", 3))).toEqual([
      { kind: "record", key: "night", entry: { name: "Night", hash: hashOf("b"), rev: 4 } },
    ]);
  });

  test("to different contents: the server wins and this device's version is kept as a copy, and goes up", () => {
    expect(plan([local("Night", "mine")], [remote("Night", "theirs", 4)], synced("Night", "a", 3))).toEqual([
      { kind: "download", name: "Night", body: "theirs", hash: hashOf("theirs"), rev: 4 },
      { kind: "upload", name: "Night (conflict)", body: "mine", hash: hashOf("mine"), baseRev: 0, copy: true },
    ]);
  });

  test("made on two devices before either synced: the same rule (nothing is lost)", () => {
    expect(plan([local("Night", "mine")], [remote("Night", "theirs", 1)])).toEqual([
      { kind: "download", name: "Night", body: "theirs", hash: hashOf("theirs"), rev: 1 },
      { kind: "upload", name: "Night (conflict)", body: "mine", hash: hashOf("mine"), baseRev: 0, copy: true },
    ]);
  });

  test("edited here, deleted there: the edit wins and goes up again", () => {
    expect(plan([local("Night", "b")], [remote("Night", "", 4, true)], synced("Night", "a", 3))).toEqual([
      { kind: "upload", name: "Night", body: "b", hash: hashOf("b"), baseRev: 4 },
    ]);
  });

  test("deleted here, edited there: the edit wins and comes down", () => {
    expect(plan([], [remote("Night", "b", 4)], synced("Night", "a", 3))).toEqual([
      { kind: "download", name: "Night", body: "b", hash: hashOf("b"), rev: 4 },
    ]);
  });

  test("deleted on both: the record is forgotten", () => {
    expect(plan([], [remote("Night", "", 4, true)], synced("Night", "a", 3))).toEqual([
      { kind: "record", key: "night", entry: null },
    ]);
  });
});

describe("names", () => {
  test("names differing only in case are one profile; the server's spelling comes down", () => {
    expect(plan([local("night", "a")], [remote("NIGHT", "b", 4)], synced("night", "a", 3))).toEqual([
      { kind: "download", name: "NIGHT", body: "b", hash: hashOf("b"), rev: 4 },
    ]);
  });

  test("the copy's name is free on both sides", () => {
    const taken = new Set(["night (conflict)", "night (conflict 2)"]);
    expect(conflictName("Night", (k) => taken.has(k))).toBe("Night (conflict 3)");
  });

  test(`the copy's name stays within ${MAX_NAME_CHARS} characters and never ends in a dot`, () => {
    const name = conflictName(`${"夜".repeat(60)}.`, () => false);
    expect([...name].length).toBeLessThanOrEqual(MAX_NAME_CHARS);
    expect(name.endsWith(" (conflict)")).toBe(true);
    const dotted = conflictName(`${"a".repeat(52)}...`, () => false);
    expect(dotted).toBe(`${"a".repeat(52)} (conflict)`);
  });

  test("the order is by name, so the same inputs give the same plan", () => {
    const actions = plan([local("b", "1"), local("A", "2")], []);
    expect(actions.map((a) => ("name" in a ? a.name : ""))).toEqual(["A", "b"]);
  });
});
