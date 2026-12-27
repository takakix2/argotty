/**
 * The tab name: the current directory of the tab's active pane (`pty.rs`).
 *
 * - A tab shows where; the OSC 2 title and the foreground process are shown in the header and footer.
 * - Home is shortened to `~`. CSS cuts the left side when it does not fit.
 * - A new tab shows the ship for at least `SHIP_MIN_MS`, so that it does not flicker into a path.
 * - A tab keeps its place while a new split has not reported one.
 * - Without a directory the tab shows the ship: alone while still waiting, and with the tab number after
 *   that, unless it is the only tab.
 *
 * Pure (no Tauri), for the tests.
 */

/** `path` in `~` form if it is inside home. Accepts both `/` and `\` as separators. */
export function shortenHome(path: string, home: string | undefined): string {
  if (!home) return path;
  const h = home.replace(/[\\/]+$/, "");
  if (!h) return path;
  if (path === h) return "~";
  const next = path.charAt(h.length);
  if (path.startsWith(h) && (next === "/" || next === "\\")) return `~${path.slice(h.length)}`;
  return path;
}

/** How long to wait for the directory after opening the PTY. After that it counts as unknown. */
export const PLACE_WAIT_MS = 1500;

/** Whether we are still waiting. `since` is when the PTY was opened (undefined if not yet, which counts as
 *  waiting). */
export function stillWaitingForPlace(since: number | undefined, now: number): boolean {
  return since === undefined || now - since < PLACE_WAIT_MS;
}

/** The shortest time a new tab shows the ship. */
export const SHIP_MIN_MS = 600;

/**
 * Which directory the tab names now. `previous` is the one it showed last (undefined for a new tab).
 * `repaintAt` is when the answer may change without any event arriving.
 */
export function placeToShow(
  cwd: string | undefined,
  previous: string | undefined,
  since: number | undefined,
  now: number,
): { cwd: string | undefined; waiting: boolean; repaintAt?: number } {
  if (previous === undefined && since !== undefined && now - since < SHIP_MIN_MS) {
    return { cwd: undefined, waiting: true, repaintAt: since + SHIP_MIN_MS };
  }
  const waiting = stillWaitingForPlace(since, now);
  if (cwd) return { cwd, waiting };
  if (!waiting) return { cwd: undefined, waiting };
  return { cwd: previous, waiting, repaintAt: since === undefined ? undefined : since + PLACE_WAIT_MS };
}

/** What a tab shows: text (nothing if empty) and whether to show the ship. */
export interface TabLabel {
  text: string;
  ship: boolean;
}

/** The path; without one the ship, joined by the tab number once the wait is over. */
export function tabLabel(
  cwd: string | undefined,
  number: number,
  home: string | undefined,
  waiting: boolean,
  alone = false,
): TabLabel {
  if (cwd) return { text: shortenHome(cwd, home), ship: false };
  return { text: waiting || alone ? "" : `${number}`, ship: true };
}
