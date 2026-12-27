// spaceAsk.ts: lets other windows (settings) ask the main window to do something about spaces.
//
// Only the main window touches space sync and its local record (`~/.argo/space-state.json`). The guard
// that keeps a single run (`running` in `cloudSpace.ts`) works per window, so a run started by the
// settings window would overlap with the main one: the same files are downloaded twice and the later
// writes are all refused as `changed` (every first login, which happens in the settings window). The same
// goes for logout: if the settings window cleared the record, a sync still running in the main window
// could write the old uid back.
// So the settings window only asks from here; `startSpaceSync` in `cloudSpace.ts` receives it.

import { emit } from "@tauri-apps/api/event";

export const SPACE_SYNC_EVENT = "space-sync-request";
export const SPACE_FORGET_EVENT = "space-forget";

/** Right after login: have the main window run one sync. */
export function askSpaceSync(): Promise<void> {
  return emit(SPACE_SYNC_EVENT).catch(() => undefined);
}

/** Logged out: have the main window forget the record once any running sync is over. */
export function askSpaceForget(): Promise<void> {
  return emit(SPACE_FORGET_EVENT).catch(() => undefined);
}
