// spaceMerge.ts: decides how spaces sync. No side effects (tests in
// `tests/frontend/spaceMerge.test.ts`).
//
// The same three-way comparison as the profiles' `syncMerge.ts` (local folder, server list, this device's
// record), plus three things specific to spaces:
// - Deferred (`pending`): files over 20 MB are not downloaded but marked in the record. Being absent locally
//   does not mean "deleted here".
// - Requested (`wanted`): `argotty-space get` and the download button in the list. Downloaded even if large.
// - Untouchable (`untouchable`): what the scan left out (over 100 MB, unusable name). Never deleted from the
//   server even though it looks absent locally.
//
// The server holds hashes, so contents are not needed for comparison.
// Nothing is thrown away: only what one side deleted and the other left untouched disappears. If both changed it,
// the local file is moved to `name (conflict).ext` before the server's is downloaded.

export const AUTO_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_PART_BYTES = 255;

export type Kind = "file" | "note";
export type LocalFile = { path: string; size: number; sha256: string; kind: Kind; body?: string };
export type RemoteFile = {
  path: string;
  kind: Kind;
  size: number;
  sha256: string;
  body?: string;
  rev: number;
  updated_at: number;
  updated_by: string;
  /** The server removed the bytes after a plan ended and kept the row: the file here
   *  is never removed for it, and nothing is there to download. */
  purged?: boolean;
  deleted: boolean;
};
export type SpaceEntry = { path: string; hash: string; rev: number; pending: boolean };
/** The record: `path_key` -> what it looked like when last agreed. */
export type SpaceEntries = Record<string, SpaceEntry>;

/** Whether the local file is still as planned (`null` = should not exist). Rust checks right before writing
 *  or removing (`still_as_planned` in `space.rs`). */
type Expected = string | null;

export type SpaceAction =
  | { kind: "upload"; file: LocalFile; baseRev: number }
  | { kind: "deleteRemote"; path: string; baseRev: number }
  | { kind: "download"; remote: RemoteFile; expected: Expected }
  /** Mark in the record without downloading (large files). No old version exists locally either. */
  | { kind: "defer"; remote: RemoteFile }
  | { kind: "removeLocal"; path: string; expected: string }
  /** Deleted on the server, and still here byte for byte while this device has no readable state: it is moved
   *  out of the space, not uploaded. */
  | { kind: "setAside"; path: string; expected: string }
  /** Conflict: move the local file to `to` (followed by `download` and an `upload` of `to`). */
  | { kind: "keepLocalAs"; from: string; to: string; sha256: string }
  | { kind: "record"; key: string; entry: SpaceEntry | null };

export const pathKey = (path: string): string => path.toLowerCase();

const bytes = (s: string) => new TextEncoder().encode(s).byteLength;

/** Name that keeps the local file on conflict: `stem (conflict).ext` in the same folder. Picks one that
 *  neither side has (kept within 255 bytes). */
export function conflictPath(path: string, taken: (key: string) => boolean): string {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let n = 1; ; n++) {
    const suffix = `${n === 1 ? " (conflict)" : ` (conflict ${n})`}${ext}`;
    let s = stem;
    while (s && bytes(s + suffix) > MAX_PART_BYTES) s = [...s].slice(0, -1).join("");
    const candidate = `${dir}${s.trimEnd()}${suffix}`;
    if (!taken(pathKey(candidate))) return candidate;
  }
}

/** Downloaded without asking: notes (small, their content is in the list) and up to 20 MB. */
const fetchesByItself = (r: RemoteFile) => r.kind === "note" || r.size <= AUTO_DOWNLOAD_BYTES;

/**
 * The entries of the state that may be compared with this server for this person: none when the state was written
 * for someone else or against another server. An entry says "the server had this rev when we last agreed"; read
 * against a server that never had it (the dev server's state, then production), every known file would look
 * deleted there and be removed here. Starting with none, every local file is new and goes up instead.
 */
export function entriesFor(state: { uid: string; server?: string; entries: SpaceEntries }, uid: string, server: string): SpaceEntries {
  return stateMatches(state, uid, server) ? { ...state.entries } : {};
}

/** Whether this state was written for this person against this server. */
export function stateMatches(state: { uid: string; server?: string }, uid: string, server: string): boolean {
  return state.uid === uid && (state.server ?? "") === server;
}

/** Folders a tool can fill again (`is_rebuilt_dir` in `space_fs.rs`, by name). */
const REBUILT = new Set(["node_modules", "__pycache__"]);

/**
 * Whether the scan left this path out, itself or with a folder above it. The scan names a folder once and does
 * not look inside, so without this its files would look deleted here and be removed everywhere. Paths in a
 * `REBUILT` folder that an older version sent are not brought down either.
 */
export function leftOut(skipped: ReadonlySet<string>, key: string): boolean {
  if (skipped.has(key)) return true;
  for (let i = key.indexOf("/"), from = 0; i >= 0; from = i + 1, i = key.indexOf("/", from)) {
    if (skipped.has(key.slice(0, i)) || REBUILT.has(key.slice(from, i))) return true;
  }
  return false;
}

/** The list of actions. The order is fixed (by `path_key`; a conflict is move, then download, then upload). */
export function planSpace(
  local: LocalFile[],
  remote: RemoteFile[],
  entries: SpaceEntries = {},
  wanted: ReadonlySet<string> = new Set(),
  untouchable: ReadonlySet<string> = new Set(),
  /** This device has no state it may read (`stateMatches` is false): its files cannot be told apart from new
   *  ones by the entries. */
  unknownHistory = false,
): SpaceAction[] {
  const L = new Map(local.map((f) => [pathKey(f.path), f]));
  const R = new Map(remote.map((f) => [pathKey(f.path), f]));
  const keys = [...new Set([...L.keys(), ...R.keys(), ...Object.keys(entries)])].sort();
  const taken = new Set(keys);
  const actions: SpaceAction[] = [];

  const bringDown = (r: RemoteFile, key: string, expected: Expected) => {
    // If an old version exists locally, update it even if large (this device had the file).
    if (expected !== null || fetchesByItself(r) || wanted.has(key)) actions.push({ kind: "download", remote: r, expected });
    else actions.push({ kind: "defer", remote: r });
  };

  for (const key of keys) {
    if (leftOut(untouchable, key)) continue;
    const l = L.get(key);
    const r = R.get(key);
    const s = entries[key];
    const rAlive = r !== undefined && !r.deleted;
    if (rAlive && r.purged) {
      // Carried again (not `untouchable`): what is here goes back up; what was deleted here goes there too.
      if (l) actions.push({ kind: "upload", file: l, baseRev: r.rev });
      else if (s && !s.pending) actions.push({ kind: "deleteRemote", path: r.path, baseRev: r.rev });
      continue;
    }
    const remoteRev = r?.rev ?? 0;
    // A deferred file being absent does not mean it was deleted.
    const localChanged = l ? !s || l.sha256 !== s.hash : s !== undefined && !s.pending;
    const remoteChanged = remoteRev !== (s?.rev ?? 0);

    if (!localChanged && !remoteChanged) {
      if (s?.pending && l) actions.push({ kind: "record", key, entry: { ...s, pending: false } }); // downloaded by hand
      else if (s?.pending && rAlive && wanted.has(key)) actions.push({ kind: "download", remote: r, expected: null });
      else if (!l && !rAlive && s) actions.push({ kind: "record", key, entry: null });
      continue;
    }

    if (localChanged && !remoteChanged) {
      if (l) actions.push({ kind: "upload", file: l, baseRev: remoteRev });
      else if (rAlive) actions.push({ kind: "deleteRemote", path: r.path, baseRev: remoteRev });
      else actions.push({ kind: "record", key, entry: null });
      continue;
    }

    if (!localChanged && remoteChanged) {
      if (rAlive) bringDown(r, key, l?.sha256 ?? null);
      else if (l) actions.push({ kind: "removeLocal", path: l.path, expected: l.sha256 });
      else if (s) actions.push({ kind: "record", key, entry: null });
      continue;
    }

    // Both changed.
    if (l && rAlive) {
      if (r.sha256 === l.sha256) {
        actions.push({ kind: "record", key, entry: { path: r.path, hash: r.sha256, rev: r.rev, pending: false } });
        continue;
      }
      // The server wins. The local file is kept under another name and uploaded too (a new name, so from rev 0).
      const copy = conflictPath(l.path, (k) => taken.has(k));
      taken.add(pathKey(copy));
      actions.push({ kind: "keepLocalAs", from: l.path, to: copy, sha256: l.sha256 });
      bringDown(r, key, null);
      actions.push({ kind: "upload", file: { ...l, path: copy }, baseRev: 0 });
    } else if (l && unknownHistory && !s && r?.deleted && r.sha256 === l.sha256) {
      // The tombstone keeps the hash of what was deleted: this is that file, left over here. Uploading it
      // would undo the delete.
      actions.push({ kind: "setAside", path: l.path, expected: l.sha256 });
    } else if (l) {
      // Edited here what was deleted on the server: the edit wins.
      actions.push({ kind: "upload", file: l, baseRev: remoteRev });
    } else if (rAlive) {
      // Edited on the server what was deleted here: the edit wins.
      bringDown(r, key, null);
    } else {
      actions.push({ kind: "record", key, entry: null });
    }
  }
  return actions;
}
