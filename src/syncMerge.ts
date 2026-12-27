// syncMerge.ts: how cloud sync decides. No side effects (tests in
// `tests/frontend/syncMerge.test.ts`).
//
// Three things are compared: the local files, the server's list, and this computer's record (the content
// hash and server rev at the last sync). Names are case-insensitive (`name_key`, as in
// `existing_spelling` in `profiles.rs`).
//
// | Local | Server | Action |
// |---|---|---|
// | changed | unchanged | upload (delete if deleted) |
// | unchanged | changed | download (remove locally if removed) |
// | both | | same content: just fix the record. Different: the server wins; the local one is kept as `name (conflict)` and uploaded |
// | deleted here + edited on server | | the edit wins (download) |
// | edited here + deleted on server | | the edit wins (upload again) |
//
// Nothing is thrown away: only what was deleted on one side and untouched on the other disappears.

export const MAX_NAME_CHARS = 64;

export type LocalProfile = { name: string; body: string; hash: string };
export type RemoteProfile = { name: string; body: string; rev: number; updated_at: number; deleted: boolean };
export type SyncEntry = { name: string; hash: string; rev: number };
/** The record: `name_key` → its state at the last sync. */
export type SyncEntries = Record<string, SyncEntry>;

export type Action =
  /** `copy`: a new name that keeps the local version after a conflict; it does not exist locally yet, so
   *  it is written locally along with the upload. */
  | { kind: "upload"; name: string; body: string; hash: string; baseRev: number; copy?: true }
  | { kind: "deleteRemote"; name: string; baseRev: number }
  | { kind: "download"; name: string; body: string; hash: string; rev: number }
  | { kind: "removeLocal"; name: string }
  /** Changes nothing; only sets the record to this state (both sides had the same content, or both deleted it). */
  | { kind: "record"; key: string; entry: SyncEntry | null };

export const nameKey = (name: string): string => name.toLowerCase();

/** The name under which the local version is kept after a conflict: one free on both sides, within 64
 *  characters. */
export function conflictName(name: string, taken: (key: string) => boolean): string {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? " (conflict)" : ` (conflict ${n})`;
    const room = MAX_NAME_CHARS - [...suffix].length;
    const stem = [...name].slice(0, room).join("").trimEnd().replace(/\.+$/, "");
    const candidate = `${stem}${suffix}`;
    if (!taken(nameKey(candidate))) return candidate;
  }
}

/**
 * The list of actions, in a fixed order (by `name_key`), so the same inputs give the same answer.
 * `hashOf` hashes the server's content the same way as the local files.
 */
export function planSync(
  local: LocalProfile[],
  remote: RemoteProfile[],
  entries: SyncEntries,
  hashOf: (body: string) => string,
): Action[] {
  const L = new Map(local.map((p) => [nameKey(p.name), p]));
  const R = new Map(remote.map((p) => [nameKey(p.name), p]));
  const keys = [...new Set([...L.keys(), ...R.keys(), ...Object.keys(entries)])].sort();
  const taken = new Set(keys);
  const actions: Action[] = [];

  for (const key of keys) {
    const l = L.get(key);
    const r = R.get(key);
    const s = entries[key];
    const rAlive = r !== undefined && !r.deleted;
    const remoteRev = r?.rev ?? 0;
    const localChanged = l ? !s || l.hash !== s.hash : s !== undefined;
    const remoteChanged = remoteRev !== (s?.rev ?? 0);

    if (!localChanged && !remoteChanged) {
      // Only a tombstone, on neither side and with no record: nothing to do. With a record and gone from
      // both sides, forget it.
      if (!l && !rAlive && s) actions.push({ kind: "record", key, entry: null });
      continue;
    }

    if (localChanged && !remoteChanged) {
      if (l) actions.push({ kind: "upload", name: l.name, body: l.body, hash: l.hash, baseRev: remoteRev });
      else if (rAlive) actions.push({ kind: "deleteRemote", name: r.name, baseRev: remoteRev });
      else actions.push({ kind: "record", key, entry: null });
      continue;
    }

    if (!localChanged && remoteChanged) {
      if (rAlive) actions.push({ kind: "download", name: r.name, body: r.body, hash: hashOf(r.body), rev: r.rev });
      else if (l) actions.push({ kind: "removeLocal", name: l.name });
      else if (s) actions.push({ kind: "record", key, entry: null });
      continue;
    }

    // Both changed.
    if (l && rAlive) {
      const remoteHash = hashOf(r.body);
      if (remoteHash === l.hash) {
        actions.push({ kind: "record", key, entry: { name: r.name, hash: remoteHash, rev: r.rev } });
        continue;
      }
      // The server wins. The local version is kept under another name and uploaded too (new name: from rev 0).
      actions.push({ kind: "download", name: r.name, body: r.body, hash: remoteHash, rev: r.rev });
      const copy = conflictName(l.name, (k) => taken.has(k));
      taken.add(nameKey(copy));
      actions.push({ kind: "upload", name: copy, body: l.body, hash: l.hash, baseRev: 0, copy: true });
    } else if (l) {
      // Edited locally something deleted on the server: the edit wins.
      actions.push({ kind: "upload", name: l.name, body: l.body, hash: l.hash, baseRev: remoteRev });
    } else if (rAlive) {
      // Edited on the server something deleted locally: the edit wins.
      actions.push({ kind: "download", name: r.name, body: r.body, hash: hashOf(r.body), rev: r.rev });
    } else {
      actions.push({ kind: "record", key, entry: null });
    }
  }
  return actions;
}
