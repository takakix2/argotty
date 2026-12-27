// Decision table of space sync (`src/spaceMerge.ts`): each row of the table one by one, plus the three cases
// specific to spaces.
import { describe, expect, test } from "bun:test";
import {
  AUTO_DOWNLOAD_BYTES,
  conflictPath,
  entriesFor,
  leftOut,
  planSpace,
  type LocalFile,
  type RemoteFile,
  type SpaceEntries,
} from "../../src/spaceMerge";

const h = (content: string) => `h(${content})`;
const local = (path: string, content: string, size = 10): LocalFile => ({ path, size, sha256: h(content), kind: "file" });
const remote = (path: string, content: string, rev: number, opts: { deleted?: boolean; size?: number; kind?: "file" | "note" } = {}): RemoteFile => ({
  path,
  kind: opts.kind ?? "file",
  size: opts.deleted ? 0 : (opts.size ?? 10),
  sha256: h(content),
  rev,
  updated_at: 0,
  updated_by: "u",
  deleted: opts.deleted ?? false,
});
const synced = (path: string, content: string, rev: number, pending = false): SpaceEntries => ({
  [path.toLowerCase()]: { path, hash: h(content), rev, pending },
});
const BIG = AUTO_DOWNLOAD_BYTES + 1;

describe("nothing changed", () => {
  test("in step", () => {
    expect(planSpace([local("a.png", "x")], [remote("a.png", "x", 3)], synced("a.png", "x", 3))).toEqual([]);
  });

  test("an old tombstone this device never held", () => {
    expect(planSpace([], [remote("gone.png", "", 2, { deleted: true })])).toEqual([]);
  });
});

describe("only this device changed", () => {
  test("a new file goes up from rev 0", () => {
    const l = local("shot.png", "x");
    expect(planSpace([l], [])).toEqual([{ kind: "upload", file: l, baseRev: 0 }]);
  });

  test("an edited file goes up from the rev it was in step at", () => {
    const l = local("a.png", "new");
    expect(planSpace([l], [remote("a.png", "old", 4)], synced("a.png", "old", 4))).toEqual([{ kind: "upload", file: l, baseRev: 4 }]);
  });

  test("a file removed here is removed on the server", () => {
    expect(planSpace([], [remote("a.png", "x", 4)], synced("a.png", "x", 4))).toEqual([{ kind: "deleteRemote", path: "a.png", baseRev: 4 }]);
  });
});

describe("only the server changed", () => {
  test("a new file comes down (nothing here to protect)", () => {
    const r = remote("a.png", "x", 1);
    expect(planSpace([], [r])).toEqual([{ kind: "download", remote: r, expected: null }]);
  });

  test("an edited file comes down over the copy here, if that copy is still as it was", () => {
    const r = remote("a.png", "new", 5);
    expect(planSpace([local("a.png", "old")], [r], synced("a.png", "old", 4))).toEqual([
      { kind: "download", remote: r, expected: h("old") },
    ]);
  });

  test("a file removed on the server is removed here", () => {
    expect(planSpace([local("a.png", "x")], [remote("a.png", "", 5, { deleted: true })], synced("a.png", "x", 4))).toEqual([
      { kind: "removeLocal", path: "a.png", expected: h("x") },
    ]);
  });
});

describe("both changed", () => {
  test("to the same content: only the record moves", () => {
    expect(planSpace([local("a.png", "same")], [remote("a.png", "same", 5)], synced("a.png", "old", 4))).toEqual([
      { kind: "record", key: "a.png", entry: { path: "a.png", hash: h("same"), rev: 5, pending: false } },
    ]);
  });

  test("differently: this device's copy moves aside and goes up, the server's comes down", () => {
    const l = local("dir/a.png", "mine");
    const r = remote("dir/a.png", "theirs", 5);
    expect(planSpace([l], [r], synced("dir/a.png", "old", 4))).toEqual([
      { kind: "keepLocalAs", from: "dir/a.png", to: "dir/a (conflict).png", sha256: h("mine") },
      { kind: "download", remote: r, expected: null },
      { kind: "upload", file: { ...l, path: "dir/a (conflict).png" }, baseRev: 0 },
    ]);
  });

  test("edited here, removed there: the edit wins", () => {
    const l = local("a.png", "mine");
    expect(planSpace([l], [remote("a.png", "", 5, { deleted: true })], synced("a.png", "old", 4))).toEqual([
      { kind: "upload", file: l, baseRev: 5 },
    ]);
  });

  test("removed here, edited there: the edit wins", () => {
    const r = remote("a.png", "theirs", 5);
    expect(planSpace([], [r], synced("a.png", "old", 4))).toEqual([{ kind: "download", remote: r, expected: null }]);
  });
});

describe("large files", () => {
  test("a new one over 20 MB is listed, not fetched", () => {
    const r = remote("movie.mp4", "x", 1, { size: BIG });
    expect(planSpace([], [r])).toEqual([{ kind: "defer", remote: r }]);
  });

  test("…and its absence here is not a delete", () => {
    expect(planSpace([], [remote("movie.mp4", "x", 1, { size: BIG })], synced("movie.mp4", "x", 1, true))).toEqual([]);
  });

  test("asked for (argotty-space get, ⤓), it comes down", () => {
    const r = remote("movie.mp4", "x", 1, { size: BIG });
    expect(planSpace([], [r], synced("movie.mp4", "x", 1, true), new Set(["movie.mp4"]))).toEqual([
      { kind: "download", remote: r, expected: null },
    ]);
  });

  test("once here, the record stops saying pending", () => {
    expect(planSpace([local("movie.mp4", "x", BIG)], [remote("movie.mp4", "x", 1, { size: BIG })], synced("movie.mp4", "x", 1, true))).toEqual([
      { kind: "record", key: "movie.mp4", entry: { path: "movie.mp4", hash: h("x"), rev: 1, pending: false } },
    ]);
  });

  test("a device that already has an older copy gets the new one, however large", () => {
    const r = remote("movie.mp4", "v2", 2, { size: BIG });
    expect(planSpace([local("movie.mp4", "v1", BIG)], [r], synced("movie.mp4", "v1", 1))).toEqual([
      { kind: "download", remote: r, expected: h("v1") },
    ]);
  });

  test("a large file deleted on the server while still pending here: forgotten", () => {
    expect(planSpace([], [remote("movie.mp4", "", 2, { deleted: true })], synced("movie.mp4", "x", 1, true))).toEqual([
      { kind: "record", key: "movie.mp4", entry: null },
    ]);
  });

  test("a note is always fetched, whatever it says its size is", () => {
    const r = remote("cmds.md", "x", 1, { kind: "note", size: BIG });
    expect(planSpace([], [r])).toEqual([{ kind: "download", remote: r, expected: null }]);
  });
});

describe("what the scan left out", () => {
  test("a file that grew over 100 MB is not deleted on the server", () => {
    expect(planSpace([], [remote("huge.bin", "x", 3)], synced("huge.bin", "x", 3), new Set(), new Set(["huge.bin"]))).toEqual([]);
  });
});

describe("case", () => {
  test("Shot.png here and shot.png there are one file", () => {
    expect(planSpace([local("Shot.png", "x")], [remote("shot.png", "x", 2)], synced("shot.png", "x", 2))).toEqual([]);
  });
});

describe("conflictPath", () => {
  test("keeps the folder and the extension", () => {
    expect(conflictPath("a/b/shot.png", () => false)).toBe("a/b/shot (conflict).png");
    expect(conflictPath("Makefile", () => false)).toBe("Makefile (conflict)");
    expect(conflictPath(".env", () => false)).toBe(".env (conflict)");
  });

  test("counts up past names already taken", () => {
    const taken = new Set(["a (conflict).png", "a (conflict 2).png"]);
    expect(conflictPath("a.png", (k) => taken.has(k))).toBe("a (conflict 3).png");
  });

  test("stays within 255 bytes for a long Japanese name", () => {
    const name = `${"あ".repeat(84)}.png`;
    const out = conflictPath(name, () => false);
    expect(new TextEncoder().encode(out).byteLength).toBeLessThanOrEqual(255);
    expect(out.endsWith(" (conflict).png")).toBe(true);
  });
});

describe("the state is read only against the server it was written for", () => {
  const known: SpaceEntries = { "a.txt": { path: "a.txt", hash: h("a"), rev: 3, pending: false } };
  const dev = "http://localhost:8797";
  const prod = "https://argotty-sync.navii.online";

  test("the same person and server keep their entries", () => {
    expect(entriesFor({ uid: "u", server: prod, entries: known }, "u", prod)).toEqual(known);
  });

  test("another server, another person, or a state from before the server was recorded start empty", () => {
    expect(entriesFor({ uid: "u", server: dev, entries: known }, "u", prod)).toEqual({});
    expect(entriesFor({ uid: "v", server: prod, entries: known }, "u", prod)).toEqual({});
    expect(entriesFor({ uid: "u", entries: known }, "u", prod)).toEqual({});
  });

  test("a file agreed with the dev server goes up to an empty production, it is not removed", () => {
    const files = [local("a.txt", "a")];
    // Without that check, the dev server's rev 3 against a server without the file reads as a delete there.
    expect(planSpace(files, [], known, new Set(), new Set()).map((a) => a.kind)).toEqual(["removeLocal"]);
    const entries = entriesFor({ uid: "u", server: dev, entries: known }, "u", prod);
    expect(planSpace(files, [], entries, new Set(), new Set()).map((a) => a.kind)).toEqual(["upload"]);
  });
});

describe("a sync with no readable state does not bring back what was deleted elsewhere", () => {
  const gone = [remote("a.txt", "a", 2, { deleted: true })];
  const plan = (files: ReturnType<typeof local>[], entries: SpaceEntries, unknownHistory: boolean) =>
    planSpace(files, gone, entries, new Set(), new Set(), unknownHistory);

  test("the very file that was deleted is set aside, not uploaded", () => {
    expect(plan([local("a.txt", "a")], {}, true)).toEqual([{ kind: "setAside", path: "a.txt", expected: h("a") }]);
  });

  test("other content under the deleted name still goes up", () => {
    const l = local("a.txt", "something new");
    expect(plan([l], {}, true)).toEqual([{ kind: "upload", file: l, baseRev: 2 }]);
  });

  test("with a readable state, putting the same file back is deliberate and goes up", () => {
    const l = local("a.txt", "a");
    expect(plan([l], {}, false)).toEqual([{ kind: "upload", file: l, baseRev: 2 }]);
  });

  test("a file the server never had goes up", () => {
    const l = local("new.txt", "a");
    expect(planSpace([l], [], {}, new Set(), new Set(), true)).toEqual([{ kind: "upload", file: l, baseRev: 0 }]);
  });
});

describe("bytes the server removed after a plan ended (purged)", () => {
  const gone = [{ ...remote("a.png", "a", 3), purged: true }];

  test("the file here goes back up, never away", () => {
    const l = local("a.png", "a");
    expect(planSpace([l], gone, synced("a.png", "a", 3))).toEqual([{ kind: "upload", file: l, baseRev: 3 }]);
  });

  test("nothing is downloaded on a computer without it", () => {
    expect(planSpace([], gone, {})).toEqual([]);
    expect(planSpace([], gone, synced("a.png", "a", 3, true), new Set(["a.png"]))).toEqual([]);
  });

  test("a free space leaves it alone", () => {
    expect(planSpace([], gone, synced("a.png", "a", 3), new Set(), new Set(["a.png"]))).toEqual([]);
  });

  test("deleting it here deletes it there", () => {
    expect(planSpace([], gone, synced("a.png", "a", 3))).toEqual([{ kind: "deleteRemote", path: "a.png", baseRev: 3 }]);
  });
});

describe("folders the scan left out whole", () => {
  const entry = (path: string) => ({ path, hash: h("a"), rev: 3, pending: false });

  test("files an older version sent from such a folder are not deleted anywhere", () => {
    const key = "app/node_modules/x/index.js";
    expect(planSpace([], [remote(key, "a", 3)], { [key]: entry(key) }, new Set(), new Set(["app/node_modules"]))).toEqual([]);
    const target = "rs/target/debug/app";
    expect(planSpace([], [remote(target, "a", 3)], { [target]: entry(target) }, new Set(), new Set(["rs/target"]))).toEqual([]);
  });

  test("they are not brought down to a computer without the folder", () => {
    expect(planSpace([], [remote("app/node_modules/x/index.js", "a", 3)])).toEqual([]);
  });

  test("a name that only resembles one is carried, and a real deletion still goes out", () => {
    expect(leftOut(new Set(["rs/target"]), "rs/target.txt")).toBe(false);
    expect(leftOut(new Set(), "docs/node_modules")).toBe(false);
    expect(planSpace([], [remote("rs/target.txt", "a", 3)], { "rs/target.txt": entry("rs/target.txt") }, new Set(), new Set(["rs/target"]))).toEqual([
      { kind: "deleteRemote", path: "rs/target.txt", baseRev: 3 },
    ]);
  });
});
