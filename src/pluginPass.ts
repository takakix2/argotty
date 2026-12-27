// pluginPass.ts — plugins come with the paid plan; this file says whether they may run here.
//
// The server knows who pays (`GET /v1/plan`). Once it has said "paid", a pass is kept on this computer for
// PASS_MS, so a flight or a server that does not answer never takes plugins away. Only a clear answer ends
// the pass early: "not paid", or signed out. The plugin files and the settings are never touched.
//
// Only the terminal window keeps the pass and runs plugins. The settings window learns the plan when it is
// opened, and after a purchase, and passes the answer on with `tellPlan`.

import { emit } from "@tauri-apps/api/event";
import { SYNC_URL, syncAvailable } from "./cloudSync";

export const PLAN_KNOWN_EVENT = "plan-known";
export const PASS_MS = 30 * 24 * 60 * 60 * 1000;
const KEY = "argotty-plugin-pass";

/** Development builds are open; `VITE_ARGOTTY_PLUGIN_LOCK=1` closes them, to try the lock. */
const OPEN: boolean = import.meta.env.DEV && import.meta.env.VITE_ARGOTTY_PLUGIN_LOCK !== "1";

/** Whether a kept pass (the time it ends, as text) still holds. One ending later than any could was not
 *  written by us. */
export function passHolds(kept: string | null, now: number): boolean {
  const until = Number(kept ?? NaN);
  return until > now && until <= now + PASS_MS;
}

/** Open to everyone: development, and a build without sync (no account to ask about). */
export const alwaysOpen = (): boolean => OPEN || !syncAvailable();

export function pluginsAllowed(now: number = Date.now()): boolean {
  if (alwaysOpen()) return true;
  return passHolds(localStorage.getItem(KEY), now);
}

/** Writes down what the server said (terminal window). Returns whether plugins have to be loaded or unloaded. */
export function keepPass(paid: boolean, now: number = Date.now()): boolean {
  const before = pluginsAllowed(now);
  if (paid) localStorage.setItem(KEY, String(now + PASS_MS));
  else localStorage.removeItem(KEY);
  return pluginsAllowed(now) !== before;
}

let listener: (paid: boolean) => void = () => {};
/** The Plugins page of the settings window (`pluginPage.ts`). */
export function onPlanTold(l: (paid: boolean) => void): void {
  listener = l;
}

/** The settings window learned the plan (signed out counts as not paid). */
export function tellPlan(paid: boolean): void {
  listener(paid);
  void emit(PLAN_KNOWN_EVENT, { paid }).catch(console.error);
}

/** Asks the server. Null when there is no clear answer (offline, an error, an address not confirmed yet). */
export async function askPlan(): Promise<boolean | null> {
  try {
    const { currentAccount, idToken } = await import("./syncAuth");
    if (!(await currentAccount())) return false;
    const token = await idToken();
    if (!token) return null;
    const res = await fetch(`${SYNC_URL}/v1/plan`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const { paid } = (await res.json()) as { paid?: unknown };
    return typeof paid === "boolean" ? paid : null;
  } catch {
    return null;
  }
}
