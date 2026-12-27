// cloudSpace.ts: runs the space sync.
//
// One round = read the record, the folder scan (`space_scan`) and the server list → `spaceMerge.ts` decides →
// carry out in order → write the record. Rust moves the file bytes directly to and from R2 (`space_upload` /
// `space_download`); this file only obtains signed requests from the Worker and hands them over, so the sign-in
// token never reaches Rust.
//
// A 409 (another machine wrote first) restarts from the beginning (up to twice). A failure of one item (rewritten
// locally meanwhile, over quota) skips that item and continues; the next round picks it up again.
//
// When it runs (`startSpaceSync`): at startup, when the window comes to the front, on a drop on the board, every
// 15 seconds while in front (scan, sync if changed) and every 5 minutes (30 while behind). Nothing happens on a
// signed-out machine (Firebase is not loaded either).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SYNC_URL, syncAvailable } from "./cloudSync";
import { SPACE_FORGET_EVENT, SPACE_SYNC_EVENT } from "./spaceAsk";
import { errorText, spaceLog } from "./spaceLog";
import { type SpaceLimits, UNKNOWN_LIMITS, withinLimits } from "./spaceLimits";
import {
  entriesFor,
  pathKey,
  leftOut,
  planSpace,
  stateMatches,
  type LocalFile,
  type RemoteFile,
  type SpaceEntries,
  type SpaceEntry,
} from "./spaceMerge";

export type SignedRequest = { url: string; method: "PUT" | "GET"; headers: Record<string, string>; expires_at: number };
type Scan = { dir: string; files: (LocalFile & { mtimeMs: number; text?: boolean })[]; skipped: { path: string; reason: string }[]; dirs: string[] };
/** `Requests` in `space_fs.rs`: paths asked for by `get`, and syncs asked for by `put` / `rm`. */
type Requests = { paths: string[]; sync: boolean };
type State = { uid: string; server?: string; lastSyncedAt: number; entries: SpaceEntries };

export type SpaceFailure =
  | "network"
  | "unauthorized"
  | "email_not_verified"
  | "quota_exceeded"
  | "too_large"
  | "invalid_path"
  | "path_conflict"
  | "not_text"
  | "server"
  | "local";

/** One row of the list (drawn by the board's space tab). */
export type SpaceItem = {
  path: string;
  kind: "file" | "note";
  size: number;
  /** Whether it is on this machine (otherwise it can be fetched with ⤓). */
  here: boolean;
  /** Not uploaded yet (signed out, uploading, or the upload failed). */
  localOnly: boolean;
  /** Content hash of the local copy (to check on delete that it is still as seen). */
  sha256?: string;
  body?: string;
  updatedAt: number;
};

export type SpaceView = {
  dir: string;
  items: SpaceItem[];
  /** Empty folders (this machine only, `Scan::dirs` in `space_fs.rs`). Sync carries files, so a folder
   *  reaches other machines only once something is in it. */
  dirs: string[];
  /** What the scan left out (unusable name, over 100 MB, link). */
  skipped: { path: string; reason: string }[];
  used: number;
  quota: number;
  status: "signed_out" | "idle" | "running" | "error";
  /** The last failure (including a single item's). */
  failure?: SpaceFailure;
  lastSyncedAt: number;
};

class Failure extends Error {
  constructor(readonly reason: SpaceFailure) {
    super(reason);
  }
}
class Retry extends Error {}

/** A signed request as Rust gets it. Real R2 URLs are absolute and pass through; the dev stand-in hands out a
 *  path (the server's dev presigner), which is relative to where this app reached the Worker. */
export function absolute(request: SignedRequest, base: string = SYNC_URL): SignedRequest {
  return { ...request, url: new URL(request.url, base).href };
}

const FAILURES = new Set<SpaceFailure>(["quota_exceeded", "too_large", "invalid_path", "path_conflict", "not_text"]);
/** What this space carries, as the server's list last said (`spaceLimits.ts`). */
let limits: SpaceLimits = UNKNOWN_LIMITS;
const carried = (scan: Scan): Scan => withinLimits(scan, limits);
type SpaceList = { files: RemoteFile[]; used: number; quota: number; max_file?: number; any_file?: boolean };
const limitsOf = (list: SpaceList): SpaceLimits =>
  list.max_file === undefined ? UNKNOWN_LIMITS : { maxFile: list.max_file, anyFile: list.any_file === true };

async function api<T>(token: string, method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${SYNC_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Failure("network");
  }
  if (res.ok) return (await res.json()) as T;
  const reason = ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason ?? "";
  if (res.status === 401) throw new Failure("unauthorized");
  if (res.status === 403) throw new Failure("email_not_verified");
  if (res.status === 413) throw new Failure("too_large");
  if (res.status === 409 && reason === "rev_mismatch") throw new Retry();
  if (FAILURES.has(reason as SpaceFailure)) throw new Failure(reason as SpaceFailure);
  if (res.status === 404 && method === "DELETE") return {} as T; // already gone: the desired state
  throw new Failure("server");
}

/** Items asked for (`argotty-space get`, ⤓ in the list). Remembered until fetched. */
const wanted = new Set<string>();
/** Items deleted on the space tab that are not on this machine (never fetched). With nothing local to delete,
 *  they are deleted on the server directly. */
const discarded = new Set<string>();

/** A local operation. It does not throw on failure: the item is skipped and replanned next round (`changed` =
 *  the user saved it meanwhile). */
async function localCall(cmd: string, args: Record<string, unknown>): Promise<"ok" | "changed" | "failed"> {
  try {
    await invoke(cmd, args);
    return "ok";
  } catch (e) {
    if (String(e) === "changed_locally") return "changed";
    console.warn(`[space] ${cmd} failed:`, e);
    return "failed";
  }
}

type Result = {
  lastSyncedAt: number;
  remote: RemoteFile[];
  scan: Scan;
  used: number;
  quota: number;
  skippedFailure?: SpaceFailure;
  /** Number of actions (uploaded, fetched, deleted, set aside…). A round with 0 is not logged. */
  did: number;
};

async function syncOnce(uid: string, token: string): Promise<Result> {
  const state = await invoke<State>("space_read_state");
  const entries: SpaceEntries = entriesFor(state, uid, SYNC_URL);
  for (const p of (await invoke<Requests>("space_take_requests")).paths) wanted.add(pathKey(p));
  const raw = await invoke<Scan>("space_scan");
  const list = await api<SpaceList>(token, "GET", "/v1/space/files");
  limits = limitsOf(list);
  const scan = carried(raw);
  const here = new Set(scan.files.map((f) => pathKey(f.path)));
  let did = 0;
  for (const key of [...discarded]) {
    discarded.delete(key);
    wanted.delete(key);
    const r = list.files.find((f) => !f.deleted && pathKey(f.path) === key);
    if (!r || here.has(key)) continue; // already gone, or arrived meanwhile (the user decides about local files)
    await api(token, "DELETE", "/v1/space/files", { path: r.path, base_rev: r.rev });
    r.deleted = true;
    delete entries[key];
    spaceLog("remote-discarded", { path: r.path }); // deleted on the tab something not on this machine
    did++;
  }
  const untouchable = new Set(scan.skipped.map((s) => pathKey(s.path)));
  const actions = planSpace(scan.files, list.files, entries, wanted, untouchable, !stateMatches(state, uid, SYNC_URL));
  let skippedFailure: SpaceFailure | undefined;

  const record = (entry: SpaceEntry) => {
    entries[pathKey(entry.path)] = entry;
  };

  for (const a of actions) {
    try {
      switch (a.kind) {
        case "upload": {
          const { file, baseRev } = a;
          let rev: number;
          if (file.kind === "note") {
            rev = (await api<{ file: RemoteFile }>(token, "PUT", "/v1/space/notes", { path: file.path, body: file.body ?? "", base_rev: baseRev })).file.rev;
          } else {
            const started = await api<{ upload_id: string; request: SignedRequest }>(token, "POST", "/v1/space/uploads", {
              path: file.path,
              size: file.size,
              sha256: file.sha256,
              base_rev: baseRev,
            });
            try {
              await invoke("space_upload", { path: file.path, request: absolute(started.request) });
            } catch (e) {
              // Rewritten after it was read (R2 rejects on the hash), or the network: re-read and upload next
              // round.
              console.warn("[space] upload failed:", file.path, e);
              spaceLog("failed", { action: "upload", path: file.path, size: file.size, error: errorText(e) });
              continue;
            }
            rev = (await api<{ file: RemoteFile }>(token, "POST", "/v1/space/commit", { upload_id: started.upload_id })).file.rev;
          }
          record({ path: file.path, hash: file.sha256, rev, pending: false });
          spaceLog("uploaded", { path: file.path, size: file.size, rev });
          did++;
          break;
        }
        case "deleteRemote":
          await api(token, "DELETE", "/v1/space/files", { path: a.path, base_rev: a.baseRev });
          delete entries[pathKey(a.path)];
          spaceLog("remote-deleted", { path: a.path });
          did++;
          break;
        case "download": {
          const r = a.remote;
          const done =
            r.kind === "note"
              ? await localCall("space_write_note", { path: r.path, body: r.body ?? "", expected: a.expected })
              : await localCall("space_download", {
                  path: r.path,
                  request: absolute((await api<{ request: SignedRequest }>(token, "GET", `/v1/space/download?path=${encodeURIComponent(r.path)}`)).request),
                  sha256: r.sha256,
                  expected: a.expected,
                });
          if (done === "ok") {
            record({ path: r.path, hash: r.sha256, rev: r.rev, pending: false });
            wanted.delete(pathKey(r.path));
            spaceLog("downloaded", { path: r.path, size: r.size, rev: r.rev });
          } else spaceLog("failed", { action: "download", path: r.path, size: r.size, result: done });
          did++;
          break;
        }
        case "defer": {
          // Log only the first time it is set aside (not while the same revision keeps being set aside).
          const before = entries[pathKey(a.remote.path)];
          const first = !before || !before.pending || before.rev !== a.remote.rev;
          record({ path: a.remote.path, hash: a.remote.sha256, rev: a.remote.rev, pending: true });
          if (first) {
            spaceLog("deferred", { path: a.remote.path, size: a.remote.size, rev: a.remote.rev });
            did++;
          }
          break;
        }
        case "removeLocal":
          if ((await localCall("space_remove", { path: a.path, expected: a.expected })) === "ok") {
            delete entries[pathKey(a.path)];
            spaceLog("local-removed", { path: a.path });
          } else spaceLog("failed", { action: "remove-local", path: a.path });
          did++;
          break;
        case "setAside":
          // Not done means no state may be written: with one, the next round would upload the file.
          if ((await localCall("space_set_aside", { path: a.path, expected: a.expected })) !== "ok") {
            spaceLog("failed", { action: "set-aside", path: a.path });
            throw new Retry();
          }
          spaceLog("set-aside", { path: a.path });
          did++;
          break;
        case "keepLocalAs":
          spaceLog("conflict-renamed", { from: a.from, to: a.to }); // conflict: keep the local one under another name
          did++;
          if ((await localCall("space_rename", { from: a.from, to: a.to, expected: a.sha256 })) !== "ok") {
            spaceLog("failed", { action: "conflict-rename", from: a.from, to: a.to });
            // Could not move it (rewritten meanwhile, say): stop this round, since continuing to download
            // would overwrite. The download side also checks `expected: null` (should not exist), so it would
            // not, but replan everything.
            throw new Retry();
          }
          break;
        case "record":
          if (a.entry) entries[a.key] = a.entry;
          else delete entries[a.key];
          break;
      }
    } catch (e) {
      if (e instanceof Failure && FAILURES.has(e.reason)) {
        skippedFailure = e.reason; // skip just this item (quota, name)
        spaceLog("skipped", { step: a.kind, path: "path" in a ? a.path : "file" in a ? a.file.path : "remote" in a ? a.remote.path : undefined, reason: e.reason });
        continue;
      }
      throw e;
    }
  }

  const lastSyncedAt = Date.now();
  await invoke("space_write_state", { state: { uid, server: SYNC_URL, lastSyncedAt, entries } });
  const after = await api<SpaceList>(token, "GET", "/v1/space/files");
  limits = limitsOf(after);
  return { lastSyncedAt, remote: after.files, scan: carried(await invoke<Scan>("space_scan")), used: after.used, quota: after.quota, skippedFailure, did };
}

// ── The list (for the page) ─────────────────────────────────

let view: SpaceView = { dir: "", items: [], dirs: [], skipped: [], used: 0, quota: 0, status: "signed_out", lastSyncedAt: 0 };
const listeners = new Set<(v: SpaceView) => void>();

function setView(next: Partial<SpaceView>): void {
  view = { ...view, ...next };
  for (const l of listeners) l(view);
}

export function onSpaceView(listener: (v: SpaceView) => void): () => void {
  listeners.add(listener);
  listener(view);
  return () => listeners.delete(listener);
}

/** Merges the server list and the local scan into one list (local items not on the server are "not uploaded
 *  yet"). */
export function viewItems(remote: RemoteFile[], scan: Scan): SpaceItem[] {
  const here = new Map(scan.files.map((f) => [pathKey(f.path), f]));
  const items = new Map<string, SpaceItem>();
  for (const r of remote) {
    if (r.deleted || r.purged) continue; // purged: the server has nothing to fetch, only the row
    const l = here.get(pathKey(r.path));
    items.set(pathKey(r.path), {
      path: r.path,
      kind: r.kind,
      size: r.size,
      here: l !== undefined,
      localOnly: false,
      sha256: l?.sha256,
      body: l?.body ?? r.body,
      updatedAt: r.updated_at,
    });
  }
  for (const [key, l] of here) {
    if (items.has(key)) continue;
    items.set(key, { path: l.path, kind: l.kind, size: l.size, here: true, localOnly: true, sha256: l.sha256, body: l.body, updatedAt: l.mtimeMs });
  }
  return [...items.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** A signed-out machine lists its local folder too (what is put there goes up after signing in). */
async function showLocalOnly(status: SpaceView["status"]): Promise<void> {
  const scan = await invoke<Scan>("space_scan").catch(() => null);
  if (scan) setView({ dir: scan.dir, items: viewItems([], scan), dirs: scan.dirs ?? [], skipped: scan.skipped, status });
}

/** Re-reads only the empty folders (right after creating or deleting one: empty folders trigger no sync, so
 *  they would not show until a scan). Files are not read (`space_empty_dirs` computes no hashes). */
export async function refreshSpaceDirs(): Promise<void> {
  const dirs = await invoke<string[]>("space_empty_dirs").catch(() => null);
  if (dirs) setView({ dirs });
}

// ── Only one at a time within this window ───────────────────

let running: Promise<void> | null = null;
/** The last server list read (shown with the local scan when a sync fails). */
let lastRemote: RemoteFile[] = [];
/** The last failure reason written to the log (not repeated while the same reason persists). Null after success. */
let lastLoggedFailure: SpaceFailure | null = null;
let again = false;

/** Requests a sync. A request during a run causes one more run afterwards. */
export function requestSpaceSync(): Promise<void> {
  if (!syncAvailable()) return showLocalOnly("signed_out");
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await runWithRetries();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function runWithRetries(): Promise<void> {
  const { currentAccount, idToken } = await import("./syncAuth");
  const account = await currentAccount();
  if (!account || !account.verified) return showLocalOnly("signed_out");
  setView({ status: "running" });
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      const token = await idToken();
      if (!token) throw new Failure("unauthorized");
      const r = await syncOnce(account.uid, token);
      lastRemote = r.remote;
      // Log only rounds that did something and recoveries from failure (not the idle rounds every 15 seconds).
      if (r.did > 0 || lastLoggedFailure !== null) {
        spaceLog("synced", { ms: Date.now() - started, did: r.did, attempts: attempt + 1, used: r.used, skipped: r.skippedFailure });
      }
      lastLoggedFailure = null;
      setView({
        dir: r.scan.dir,
        items: viewItems(r.remote, r.scan),
        dirs: r.scan.dirs ?? [],
        skipped: r.scan.skipped,
        used: r.used,
        quota: r.quota,
        status: r.skippedFailure ? "error" : "idle",
        failure: r.skippedFailure,
        lastSyncedAt: r.lastSyncedAt,
      });
      return;
    } catch (e) {
      if (e instanceof Retry && attempt < 2) continue;
      const reason: SpaceFailure = e instanceof Failure ? e.reason : e instanceof Retry ? "server" : "local";
      console.warn("[space] failed:", e);
      // While failing for the same reason (no network), log once.
      if (lastLoggedFailure !== reason) spaceLog("failed", { action: "sync", reason, error: errorText(e), attempts: attempt + 1 });
      lastLoggedFailure = reason;
      // Even without a sync, show what is local (so a new note or dropped file does not look like nothing
      // happened). The server side stays as last read.
      const raw = await invoke<Scan>("space_scan").catch(() => null);
      const scan = raw && carried(raw);
      if (scan) setView({ dir: scan.dir, items: viewItems(lastRemote, scan), dirs: scan.dirs ?? [], skipped: scan.skipped, status: "error", failure: reason });
      else setView({ status: "error", failure: reason });
      return;
    }
  }
}

/** ⤓ in the list: fetch a large item that was not downloaded. */
export function fetchSpaceItem(path: string): Promise<void> {
  wanted.add(pathKey(path));
  return requestSpaceSync();
}

/** "Delete" on the space tab. A local item is deleted if still as seen (the next sync deletes it on the server);
 *  one not on this machine is deleted on the server. Returns how many could not be deleted (rewritten
 *  meanwhile). */
export async function deleteSpaceItems(items: SpaceItem[]): Promise<number> {
  let kept = 0;
  for (const it of items) {
    if (!it.here) {
      discarded.add(pathKey(it.path));
      continue;
    }
    try {
      await invoke("space_remove", { path: it.path, expected: it.sha256 ?? null });
    } catch (e) {
      console.warn("[space] remove failed:", it.path, e);
      kept++;
    }
  }
  spaceLog("deleted", { paths: items.map((i) => i.path), kept, notHere: items.filter((i) => !i.here).length });
  void requestSpaceSync();
  return kept;
}

/** Forgets the record (on sign-out). The folder's contents are left alone. */
export async function forgetSpaceState(): Promise<void> {
  // Wait for a running sync: emptying the record midway would let that sync write the old uid back at its end
  // (`spaceAsk.ts`). Requests made while waiting (`again`) come after sign-out, so there is no idToken and no
  // record is written.
  while (running) await running.catch(() => undefined);
  await invoke("space_write_state", { state: { uid: "", server: "", lastSyncedAt: 0, entries: {} } });
  wanted.clear();
  lastRemote = [];
  await showLocalOnly("signed_out");
}

// ── When to run (main window) ───────────────────────────────

const SCAN_MS = 15_000;
/** Scan interval while the window is behind (files put there directly with `cp` or an editor). The scan does
 *  not rehash files with unchanged size and time, so the cost is only walking the folder (hash cache in
 *  `space_fs.rs`). */
const BEHIND_SCAN_MS = 60_000;
const LIST_MS = 5 * 60_000;
/** Server list interval while behind. `onFocusChanged` asks at once on coming forward, so there is no hurry. */
const BEHIND_LIST_MS = 30 * 60_000;

/** Whether the scan alone shows something to upload (differs from the record, or a recorded file is gone). No
 *  server needed. */
export function localDiffers(scan: Scan, entries: SpaceEntries): boolean {
  const here = new Map(scan.files.map((f) => [pathKey(f.path), f]));
  for (const [key, f] of here) if (entries[key]?.hash !== f.sha256) return true;
  const skipped = new Set(scan.skipped.map((s) => pathKey(s.path)));
  return Object.entries(entries).some(([key, e]) => !e.pending && !here.has(key) && !leftOut(skipped, key));
}

let started = false;

export async function startSpaceSync(): Promise<void> {
  if (started) return;
  started = true;
  const state = await invoke<State>("space_read_state").catch(() => null);
  if (state?.uid) void requestSpaceSync();
  else void showLocalOnly("signed_out");

  let lastList = Date.now();
  let lastScan = Date.now();
  const win = getCurrentWindow();
  // Requests from the settings window (`spaceAsk.ts`): only this window touches the sync and the record.
  void listen(SPACE_SYNC_EVENT, () => void requestSpaceSync());
  void listen(SPACE_FORGET_EVENT, () => void forgetSpaceState());
  void win.onFocusChanged(({ payload: focused }) => {
    // The sync lists, so the tick must not list again right after.
    if (focused) {
      lastList = Date.now();
      void requestSpaceSync();
    }
  });
  setInterval(() => {
    void (async () => {
      if (running) return;
      const focused = await win.isFocused().catch(() => false);
      const s = await invoke<State>("space_read_state").catch(() => null);
      if (!s?.uid) return focused ? showLocalOnly("signed_out") : undefined;
      // Whether the window is in front or not (it often is not): `argotty-space get` waits on the
      // requests, `put` / `rm` leave a sync request so they go up within this tick, and the other
      // computers' changes arrive by the list (every 5 minutes in front, 30 behind). A file placed by
      // `cp` or an editor is found by the scan: every tick in front, every minute behind.
      const requests = await invoke<Requests>("space_take_requests").catch(() => ({ paths: [], sync: false }));
      for (const p of requests.paths) wanted.add(pathKey(p));
      const listMs = focused ? LIST_MS : BEHIND_LIST_MS;
      const due = requests.paths.length > 0 || requests.sync || Date.now() - lastList > listMs;
      const scanDue = focused || Date.now() - lastScan > BEHIND_SCAN_MS;
      let scan: Scan | null = null;
      if (!due && scanDue) {
        lastScan = Date.now();
        scan = await invoke<Scan>("space_scan").catch(() => null);
      }
      if (due || (scan && localDiffers(carried(scan), s.entries))) {
        lastList = Date.now();
        await requestSpaceSync();
      }
    })();
  }, SCAN_MS);
}
