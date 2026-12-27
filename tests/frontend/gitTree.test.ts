import { describe, expect, test } from "bun:test";
import { flatRows, parentDirKey, treeRows } from "../../src/gitTree";

const files = (...paths: string[]) => paths.map((path) => ({ path }));
const shape = (rows: ReturnType<typeof treeRows<{ path: string }>>) =>
  rows.map((r) => `${"  ".repeat(r.depth)}${r.kind === "dir" ? `${r.open ? "▾" : "▸"} ${r.name} (${r.count})` : r.name}`);

describe("the changes as a tree", () => {
  test("directories first, then files, by name; a directory counts every file under it", () => {
    const rows = treeRows(files("src/b.ts", "README.md", "src/a.ts", "docs/x.md", "src/util/c.ts"), new Set());
    expect(shape(rows)).toEqual([
      "▾ docs (1)",
      "  x.md",
      "▾ src (3)",
      "  ▾ util (1)",
      "    c.ts",
      "  a.ts",
      "  b.ts",
      "README.md",
    ]);
  });

  test("a directory with only one directory in it is one line (src/tauri), as VS Code and lazygit", () => {
    const rows = treeRows(files("src-tauri/src/a.rs", "src-tauri/src/b.rs"), new Set());
    expect(shape(rows)).toEqual(["▾ src-tauri/src (2)", "  a.rs", "  b.rs"]);
    expect(rows[0].key).toBe("src-tauri/src/");
  });

  test("a closed directory hides what is under it but still counts it", () => {
    const rows = treeRows(files("src/a.ts", "src/util/c.ts", "top.txt"), new Set(["src/"]));
    expect(shape(rows)).toEqual(["▸ src (2)", "top.txt"]);
  });

  test("keys: a file is its path, a directory its path with / (a file and a directory of one name do not mix)", () => {
    const rows = treeRows(files("a/b.txt", "a/c.txt", "z.txt"), new Set());
    expect(rows.map((r) => r.key)).toEqual(["a/", "a/b.txt", "a/c.txt", "z.txt"]);
  });

  test("the plain list is the paths as they came", () => {
    expect(flatRows(files("b/x", "a")).map((r) => [r.key, r.name, r.depth])).toEqual([["b/x", "b/x", 0], ["a", "a", 0]]);
  });

  test("h goes to the directory above", () => {
    const rows = treeRows(files("src/util/c.ts", "src/a.ts"), new Set());
    expect(parentDirKey("src/util/c.ts", rows)).toBe("src/util/");
    expect(parentDirKey("src/a.ts", rows)).toBe("src/");
    expect(parentDirKey("src/", rows)).toBeNull();
  });
});

describe("empty folders in the space's tree", () => {
  test("an empty folder is a row with no count, beside and inside the folders that have files", () => {
    const rows = treeRows(files("store/shot.png", "a.txt"), new Set(), ["new", "store/drafts"]);
    expect(shape(rows)).toEqual(["▾ new (0)", "▾ store (1)", "  ▾ drafts (0)", "  shot.png", "a.txt"]);
    expect(rows.find((r) => r.name === "drafts")?.key).toBe("store/drafts/");
  });

  test("the changes tab passes none, and nothing changes for it", () => {
    expect(treeRows(files("src/a.ts"), new Set())).toEqual(treeRows(files("src/a.ts"), new Set(), []));
  });
});
