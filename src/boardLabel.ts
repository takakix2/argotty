/**
 * Pure functions that build the board's heading (`board.ts`). No Tauri, no DOM, so tests call them directly.
 *
 * The pane a section belongs to is shown as `i/n`, the same as the footer. A pin belongs to a pane: one can
 * work in one pane while reading another pane's plan on the board. The number is recounted from the current
 * layout each time (`paneLocation` in `panes.ts`).
 */

/** The number in the footer's form: which pane of how many in its tab (`2/3`). */
export function paneFraction(index: number, count: number): string {
  return `${index}/${count}`;
}

/** The path shown in the heading: the home directory becomes `~` (same rule as `tabLabel.ts`). */
export { shortenHome as boardPath } from "./tabLabel";

/** The pane to show: the pinned one if pinned and still present, otherwise the active pane.
 *  When the pinned pane closes, go back to following. The pin holds the pane itself (the session),
 *  because a remembered number would start showing a different pane once one closed. */
export function boardTarget(
  pinned: string | null,
  active: string,
  exists: (id: string) => boolean,
): { id: string; pinned: string | null } {
  if (pinned && exists(pinned)) return { id: pinned, pinned };
  return { id: active, pinned: null };
}

/**
 * "Which pane this is about", shown at the right end of the tab row. An empty string means show nothing:
 * with a single unpinned pane there is nothing to say.
 *
 * - `pane` / `count`: which pane of how many in its tab (`i/n`, as in the footer)
 * - `otherTab`: the number of the tab holding the shown pane, if it is not the visible tab (`Shell 2 · 1/2`)
 * - `pinned`: whether it is pinned (shown even with a single pane: it says the board is not following)
 */
export function boardWhere(pane: number, count: number, otherTab: number | null, pinned: boolean): string {
  if (count <= 1 && !pinned && otherTab === null) return "";
  const fraction = paneFraction(pane, count);
  return otherTab === null ? fraction : `Shell ${otherTab} · ${fraction}`;
}
