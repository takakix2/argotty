// gitTree.ts: layout of the "Changes" tab: a list of files -> screen rows (tree or flat). Pure (no DOM, no invoke).
//
// Paths are as git returns them (from the repository root, `/`-separated even on Windows; `changes` in
// `git_view.rs`). A directory whose only child is a directory is folded into one row (`src/tauri`, like VS
// Code / lazygit). A row's `key` marks selection and open state: the path for a file, path + `/` for a
// directory (so it does not collide with a file of the same name). The list is redrawn whenever git's counts
// change, so the selection is held by this key, not by row number.

export interface TreeFileRow<T> {
  kind: "file";
  key: string;
  /** Name shown (the last part in a tree, the whole path in a flat list). */
  name: string;
  depth: number;
  file: T;
}

export interface TreeDirRow {
  kind: "dir";
  key: string;
  /** Name shown (`src/tauri` when folded). */
  name: string;
  depth: number;
  /** Number of changed files below (counted even when closed). */
  count: number;
  open: boolean;
}

export type TreeRow<T> = TreeFileRow<T> | TreeDirRow;

interface Dir<T> {
  dirs: Map<string, Dir<T>>;
  files: { name: string; file: T }[];
  count: number;
}

const newDir = <T>(): Dir<T> => ({ dirs: new Map(), files: [], count: 0 });
const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Flat list (names are whole paths). */
export function flatRows<T extends { path: string }>(files: readonly T[]): TreeRow<T>[] {
  return files.map((f) => ({ kind: "file", key: f.path, name: f.path, depth: 0, file: f }));
}

/** Tree rows. A directory whose key (`dir/`) is in `collapsed` is closed and shows nothing below. Directories
 *  first, then by name.
 *  `dirs` are directories with no content (empty folders in a space, `count` 0). The "Changes" tab does not
 *  pass them. */
export function treeRows<T extends { path: string }>(
  files: readonly T[],
  collapsed: ReadonlySet<string>,
  dirs: readonly string[] = [],
): TreeRow<T>[] {
  const root = newDir<T>();
  for (const path of dirs) {
    let d = root;
    for (const p of path.split("/").filter((x) => x !== "")) {
      let next = d.dirs.get(p);
      if (!next) d.dirs.set(p, (next = newDir<T>()));
      d = next;
    }
  }
  for (const f of files) {
    const parts = f.path.split("/").filter((p) => p !== "");
    if (parts.length === 0) continue;
    let d = root;
    d.count++;
    for (const p of parts.slice(0, -1)) {
      let next = d.dirs.get(p);
      if (!next) d.dirs.set(p, (next = newDir<T>()));
      d = next;
      d.count++;
    }
    d.files.push({ name: parts[parts.length - 1], file: f });
  }

  const out: TreeRow<T>[] = [];
  const walk = (d: Dir<T>, prefix: string, depth: number): void => {
    for (const name of [...d.dirs.keys()].sort(byName)) {
      let sub = d.dirs.get(name)!;
      let label = name;
      let path = `${prefix}${name}/`;
      // Fold when the only child is one directory (`a/b/c` on one row).
      while (sub.files.length === 0 && sub.dirs.size === 1) {
        const [only, next] = [...sub.dirs.entries()][0];
        label = `${label}/${only}`;
        path = `${path}${only}/`;
        sub = next;
      }
      const open = !collapsed.has(path);
      out.push({ kind: "dir", key: path, name: label, depth, count: sub.count, open });
      if (open) walk(sub, path, depth + 1);
    }
    for (const { name, file } of [...d.files].sort((a, b) => byName(a.name, b.name))) {
      out.push({ kind: "file", key: file.path, name, depth, file });
    }
  };
  walk(root, "", 0);
  return out;
}

/** Parent of a directory key (`src/a/` -> `src/`; null at the top). Used by `h` to step out of a closed
 *  directory. */
export function parentDirKey(key: string, rows: readonly TreeRow<unknown>[]): string | null {
  const i = rows.findIndex((r) => r.key === key);
  if (i < 0) return null;
  const depth = rows[i].depth;
  for (let j = i - 1; j >= 0; j--) if (rows[j].kind === "dir" && rows[j].depth < depth) return rows[j].key;
  return null;
}
