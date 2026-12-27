// pluginEvents.ts: notifications to plugins (`argotty.on` in `pluginApi.ts`). Imports nothing.
//
// Parts of the app (bell, directory change, tab switch) just emit here and know nothing of plugins.
// With no listener nothing happens (no cost for those who do not use plugins).

/** Event names and payloads. Never change a published name or field (only add): plugins read them. */
export interface PluginEvents {
  /** A bell (BEL) rang in a pane. */
  bell: { pane: string };
  /** A pane's program sent a notification (OSC 9 / 777 / 99). */
  notify: { pane: string; text: string };
  /** A pane's current directory changed. */
  cwd: { pane: string; cwd: string };
  /** The visible tab changed. */
  tab: { number: number };
}

export type PluginEventName = keyof PluginEvents;
export const PLUGIN_EVENT_NAMES: PluginEventName[] = ["bell", "notify", "cwd", "tab"];

type Handler = (payload: never) => void;
const handlers = new Map<string, Set<Handler>>();

/** Subscribes; call the returned function to unsubscribe. Unknown names cannot be subscribed (a no-op
 *  unsubscribe is returned). */
export function onPluginEvent<K extends PluginEventName>(name: K, fn: (payload: PluginEvents[K]) => void): () => void {
  if (!PLUGIN_EVENT_NAMES.includes(name) || typeof fn !== "function") return () => {};
  let set = handlers.get(name);
  if (!set) handlers.set(name, (set = new Set()));
  set.add(fn as Handler);
  return () => void set.delete(fn as Handler);
}

/** Emits. One listener throwing does not stop the others (or the app). */
export function emitPluginEvent<K extends PluginEventName>(name: K, payload: PluginEvents[K]): void {
  const set = handlers.get(name);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      (fn as (p: PluginEvents[K]) => void)({ ...payload });
    } catch (e) {
      console.warn(`[plugin] a "${name}" handler threw`, e);
    }
  }
}

/** Removes all listeners (for tests). */
export function clearPluginEventHandlers(): void {
  handlers.clear();
}
