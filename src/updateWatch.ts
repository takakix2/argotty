/**
 * Follow the update state (`updater.rs`): the event `update-changed`, and the state as it is now
 * (`update_status`). Used by the ⚙ dot (`tabs.ts`) and the version row in Settings (`updateRow.ts`).
 *
 * Listen first, then ask. The check at launch runs in Rust while the page is still starting, and a
 * Tauri event is not kept for a listener that registers later. Asked the other way round (status, then
 * listen), a check that finishes between the two answers "nothing yet" and its event reaches no one — the
 * row in Settings (opened later) shows the update while the ⚙ never gets its dot. Once the listener is in
 * place, the check either has not finished (its event arrives) or has (the status says so).
 *
 * Pure (the two Tauri calls are passed in), so the test can put the check exactly in that gap.
 */
export function watchUpdate<V>(
  listenChanged: (handler: (v: V) => void) => Promise<unknown>,
  status: () => Promise<V>,
  apply: (v: V) => void,
): Promise<void> {
  return listenChanged(apply)
    .catch(() => {}) // no events: the status below is still worth showing
    .then(() => status())
    .then(apply)
    .catch(() => {});
}
