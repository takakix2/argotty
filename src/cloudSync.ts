// cloudSync.ts: runs one round of cloud sync.
//
// One round = read the record, local and server lists → `syncMerge.ts` decides → upload / delete on the server
//       → write / delete locally (`sync_apply` in `profile_sync.rs`) → write the record.
// A 409 on the way (another machine wrote first) restarts from the beginning (up to twice). Stopping halfway
// breaks nothing: on the next round the rows with "same content on both sides" repair the record.
//
// When it runs: right after sign-in, at startup (signed-in machines only), when a profile is saved or deleted,
// and on "Sync now". There is no periodic run (a few KB do not need polling).

import { invoke } from "@tauri-apps/api/core";
import { adoptConfig } from "./configBus";
import { currentSettings } from "./themes";
import { nameKey, planSync, type LocalProfile, type RemoteProfile, type SyncEntries } from "./syncMerge";

/** The production sync server. Built into shipped versions, so it must not move: moving it would cut off sync
 *  for old versions. */
export const PRODUCTION_SYNC_URL = "https://argotty-sync.navii.online";

/**
 * The sync server: production in shipped builds, a local development server on port 8797 in dev.
 * `VITE_ARGOTTY_SYNC_URL` overrides it (to point a dev window at production). Empty builds a version without sync.
 */
export const SYNC_URL: string =
  (import.meta.env.VITE_ARGOTTY_SYNC_URL as string | undefined) ?? (import.meta.env.DEV ? "http://localhost:8797" : PRODUCTION_SYNC_URL);

/** Terms and policy pages (served by the sync server). */
export function legalPageUrl(page: "terms" | "privacy", language: "en" | "ja"): string {
  return `${SYNC_URL}${language === "ja" ? "" : "/en"}/${page}`;
}

export const syncAvailable = (): boolean => SYNC_URL !== "";

type ProfileFile = { name: string; body: string };
type SyncState = { uid: string; lastSyncedAt: number; entries: SyncEntries; profilesInSpace?: boolean };

// Profiles live in the space (`$ARGOTTY_SPACE/argotty/profiles/`) and the space sync carries them.
// This path (`/v1/profiles`) runs only once, for the hand-over: it fetches what only the server has
// (saved by another machine on an older version) and sets `profilesInSpace` in the record. After that a
// sync request is passed to the space (`spaceAsk.ts`).

/** Whether the hand-over to the space is done (a flag in the record). */
async function handedOver(): Promise<boolean> {
  const state = await invoke<SyncState>("sync_read_state").catch(() => null);
  return state?.profilesInSpace === true;
}

type SpaceState = { lastSyncedAt: number };
const spaceLastSynced = async (): Promise<number> =>
  (await invoke<SpaceState>("space_read_state").catch(() => null))?.lastSyncedAt ?? 0;

/** Asks the space to sync and waits briefly for it to finish (the record's time advances). The main window
 *  runs it (`spaceAsk.ts`). */
async function runSpace(): Promise<void> {
  const before = await spaceLastSynced();
  setStatus({ kind: "running", lastSyncedAt: status.lastSyncedAt || before });
  const { askSpaceSync } = await import("./spaceAsk");
  await askSpaceSync();
  for (let waited = 0; waited < SPACE_WAIT_MS; waited += SPACE_POLL_MS) {
    await new Promise((r) => setTimeout(r, SPACE_POLL_MS));
    const now = await spaceLastSynced();
    if (now > before) return setStatus({ kind: "idle", lastSyncedAt: now });
  }
  setStatus({ kind: "idle", lastSyncedAt: before });
}
const SPACE_POLL_MS = 500;
const SPACE_WAIT_MS = 20_000;

export type SyncStatus =
  | { kind: "idle"; lastSyncedAt: number }
  | { kind: "running"; lastSyncedAt: number }
  /** Reason of the failure (the tail of a `settings.account.sync_error.*` key). */
  | { kind: "error"; lastSyncedAt: number; reason: SyncFailure };

export type SyncFailure = "network" | "unauthorized" | "email_not_verified" | "too_many_profiles" | "too_large" | "server" | "local";

class Failure extends Error {
  constructor(readonly reason: SyncFailure) {
    super(reason);
  }
}
class Retry extends Error {}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function api(token: string, method: "GET" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Response> {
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
  if (res.ok) return res;
  if (res.status === 401) throw new Failure("unauthorized");
  if (res.status === 403) throw new Failure("email_not_verified");
  if (res.status === 413) throw new Failure("too_large");
  if (res.status === 409) {
    const reason = ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason;
    if (reason === "too_many_profiles") throw new Failure("too_many_profiles");
    throw new Retry();
  }
  if (res.status === 404 && method === "DELETE") return res; // already gone: the desired state
  throw new Failure("server");
}

const profilePath = (name: string) => `/v1/profiles/${encodeURIComponent(name)}`;

/** One round. `uid` is the signed-in account (a record belonging to another account is treated as absent). */
async function syncOnce(uid: string, token: string): Promise<number> {
  const state = await invoke<SyncState>("sync_read_state");
  const entries: SyncEntries = state.uid === uid ? { ...state.entries } : {};

  const files = await invoke<ProfileFile[]>("sync_read_profiles");
  const local: LocalProfile[] = await Promise.all(files.map(async (f) => ({ ...f, hash: await sha256(f.body) })));
  const remote = ((await (await api(token, "GET", "/v1/profiles")).json()) as { profiles: RemoteProfile[] }).profiles;
  const remoteHash = new Map(await Promise.all(remote.map(async (r) => [r.body, await sha256(r.body)] as const)));

  const actions = planSync(local, remote, entries, (body) => remoteHash.get(body) ?? "");
  const writes: ProfileFile[] = [];
  const removes: string[] = [];
  for (const a of actions) {
    switch (a.kind) {
      case "upload": {
        const res = await api(token, "PUT", profilePath(a.name), { body: a.body, base_rev: a.baseRev });
        const { profile } = (await res.json()) as { profile: RemoteProfile };
        entries[nameKey(a.name)] = { name: a.name, hash: a.hash, rev: profile.rev };
        if (a.copy) writes.push({ name: a.name, body: a.body });
        break;
      }
      case "deleteRemote":
        await api(token, "DELETE", profilePath(a.name), { base_rev: a.baseRev });
        delete entries[nameKey(a.name)];
        break;
      case "download":
        writes.push({ name: a.name, body: a.body });
        entries[nameKey(a.name)] = { name: a.name, hash: a.hash, rev: a.rev };
        break;
      case "removeLocal":
        removes.push(a.name);
        delete entries[nameKey(a.name)];
        break;
      case "record":
        if (a.entry) entries[a.key] = a.entry;
        else delete entries[a.key];
        break;
    }
  }

  if (writes.length > 0 || removes.length > 0) {
    try {
      // If the selected profile changed, apply to this window too the settings Rust sent to the others (same
      // values if unchanged).
      adoptConfig(await invoke<typeof currentSettings>("sync_apply", { writes, removes }));
    } catch {
      throw new Failure("local");
    }
  }
  const lastSyncedAt = Date.now();
  // Once in step, what only the server had is now local (in the space). From here the space carries it.
  await invoke("sync_write_state", { state: { uid, lastSyncedAt, entries, profilesInSpace: true } });
  return lastSyncedAt;
}

// ── Only one at a time within this window ──────────────────────────

let status: SyncStatus = { kind: "idle", lastSyncedAt: 0 };
const listeners = new Set<(s: SyncStatus) => void>();
let running: Promise<void> | null = null;
let again = false;

function setStatus(next: SyncStatus): void {
  status = next;
  for (const l of listeners) l(status);
}

export function onSyncStatus(listener: (s: SyncStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => listeners.delete(listener);
}

/** Reads the last sync time from the record (when the screen opens and this window has not run yet). */
export async function loadLastSynced(uid: string): Promise<void> {
  const state = await invoke<SyncState>("sync_read_state").catch(() => null);
  if (state && state.uid === uid && status.kind === "idle" && status.lastSyncedAt === 0) {
    setStatus({ kind: "idle", lastSyncedAt: state.profilesInSpace ? await spaceLastSynced() : state.lastSyncedAt });
  }
}

/**
 * Requests a sync. A request during a run causes one more run afterwards (to pick up changes made meanwhile).
 * Does nothing when signed out, unverified, or in a build without sync.
 */
export function requestSync(): Promise<void> {
  if (!syncAvailable()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      if (await handedOver()) await runSpace();
      else await runWithRetries();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function runWithRetries(): Promise<void> {
  const { currentAccount, idToken } = await import("./syncAuth");
  const account = await currentAccount();
  if (!account || !account.verified) return;
  setStatus({ kind: "running", lastSyncedAt: status.lastSyncedAt });
  for (let attempt = 0; ; attempt++) {
    try {
      const token = await idToken();
      if (!token) throw new Failure("unauthorized");
      setStatus({ kind: "idle", lastSyncedAt: await syncOnce(account.uid, token) });
      return;
    } catch (e) {
      if (e instanceof Retry && attempt < 2) continue;
      const reason: SyncFailure = e instanceof Failure ? e.reason : e instanceof Retry ? "server" : "local";
      console.warn("[sync] failed:", e);
      setStatus({ kind: "error", lastSyncedAt: status.lastSyncedAt, reason });
      return;
    }
  }
}

/** Forgets the record (on sign-out). Local profiles are left as they are. */
export async function forgetSyncState(): Promise<void> {
  // Keep the hand-over flag (the old path is not needed even after signing in again).
  const profilesInSpace = await handedOver();
  await invoke("sync_write_state", { state: { uid: "", lastSyncedAt: 0, entries: {}, profilesInSpace } });
  setStatus({ kind: "idle", lastSyncedAt: 0 });
}

/** At startup (main window): run once if this machine has signed in before. Otherwise Firebase is not even
 *  loaded. */
export async function syncAtStartup(): Promise<void> {
  if (!syncAvailable()) return;
  const state = await invoke<SyncState>("sync_read_state").catch(() => null);
  if (!state?.uid || state.profilesInSpace) return; // after the hand-over the space runs at startup by itself
  await requestSync();
}

// ── After appearance changes (`commitConfig` in `configBus.ts`) ──────

/** Waits while changes keep coming (items adjusted one after another, a slider released several times). */
const SOON_MS = 3000;
let soonTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Call after saving settings. Waits a little, then syncs once. Does nothing if no profile is selected (nowhere
 * the save would be copied to) or this machine has never signed in; Firebase is not even loaded.
 */
export function syncSoon(): void {
  if (!syncAvailable() || !currentSettings.profile) return;
  if (soonTimer) clearTimeout(soonTimer);
  soonTimer = setTimeout(() => {
    soonTimer = null;
    void (async () => {
      const state = await invoke<SyncState>("sync_read_state").catch(() => null);
      if (state?.uid) await requestSync();
    })();
  }, SOON_MS);
}
