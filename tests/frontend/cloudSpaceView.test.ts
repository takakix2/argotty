import { describe, expect, test } from "bun:test";
import { viewItems } from "../../src/cloudSpace";
import type { RemoteFile } from "../../src/spaceMerge";

const remote = (path: string, over: Partial<RemoteFile> = {}): RemoteFile => ({
  path, kind: "file", size: 1, sha256: path, rev: 1, updated_at: 1, updated_by: "me", deleted: false, ...over,
});
const scan = (paths: string[]) =>
  ({ dir: "/space", files: paths.map((path) => ({ path, kind: "file", size: 1, sha256: path, mtimeMs: 1 })), dirs: [], skipped: [] }) as unknown as Parameters<typeof viewItems>[1];

describe("viewItems", () => {
  test("a file whose bytes the server removed is listed only where a copy is, as not on the server", () => {
    const gone = [remote("a.png", { purged: true }), remote("b.png", { purged: true }), remote("c.png")];
    expect(viewItems(gone, scan(["b.png"])).map((i) => [i.path, i.here, i.localOnly])).toEqual([
      ["b.png", true, true],
      ["c.png", false, false],
    ]);
  });
});
