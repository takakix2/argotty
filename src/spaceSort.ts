// spaceSort.ts: for the space usage view: sorting, folder totals, how full, elapsed time. Pure (no DOM, no invoke).
//
// Cleaning up is left to the person (nothing is deleted automatically); this only shows what is heavy or old.
// Largest and oldest orders use a flat list: in a tree they would only sort within folders, and the heaviest
// item would not come to the top.

import { shortenHome } from "./tabLabel";

export type SpaceSort = "name" | "size" | "age";

export const SPACE_SORTS: readonly SpaceSort[] = ["name", "size", "age"];

type Sized = { path: string; size: number; updatedAt: number };

const byPath = (a: Sized, b: Sized): number => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/** A sorted copy (the input is unchanged). Equal size or time falls back to path order, so rows do not swap
 *  on redraw. */
export function sortSpaceItems<T extends Sized>(items: readonly T[], by: SpaceSort): T[] {
  const out = [...items];
  if (by === "size") return out.sort((a, b) => b.size - a.size || byPath(a, b));
  if (by === "age") return out.sort((a, b) => a.updatedAt - b.updatedAt || byPath(a, b));
  return out.sort(byPath);
}

/** Total content per folder key (`a/`, `a/b/`, the same form as the keys in `gitTree.ts`). Keys of collapsed
 *  rows (`a/b/`) are here too. */
export function folderSizes(items: readonly { path: string; size: number }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const it of items) {
    const parts = it.path.split("/").filter((p) => p !== "");
    let key = "";
    for (const p of parts.slice(0, -1)) {
      key += `${p}/`;
      out.set(key, (out.get(key) ?? 0) + it.size);
    }
  }
  return out;
}

export type UsageLevel = "ok" | "warn" | "full";

/** How full (clamped to 0-1) and its color level: yellow at 80%, red at 95%. Nothing (null) when the quota is
 *  unknown (0). */
export function usageMeter(used: number, quota: number): { frac: number; level: UsageLevel } | null {
  if (!(quota > 0)) return null;
  const frac = Math.min(1, Math.max(0, used / quota));
  return { frac, level: frac >= 0.95 ? "full" : frac >= 0.8 ? "warn" : "ok" };
}

/** Elapsed time as a number and unit for `Intl.RelativeTimeFormat` ("3 months ago"). A future time (clock
 *  skew) is 0 seconds ago. */
export function elapsed(then: number, now: number): { value: number; unit: Intl.RelativeTimeFormatUnit } {
  const s = Math.max(0, Math.floor((now - then) / 1000));
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 86400],
    ["month", 30 * 86400],
    ["week", 7 * 86400],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, len] of steps) if (s >= len) return { value: -Math.floor(s / len), unit };
  return { value: s === 0 ? 0 : -s, unit: "second" };
}

/**
 * The local path of the space, shown at the top of the tab so that people and agents know where it is.
 * The real path on this machine, with home shortened to `~` and a trailing separator (so it reads as
 * "the contents are below"). Shortening uses `shortenHome`, like tab and board titles.
 */
export function spaceRootLabel(dir: string, home: string | undefined, windows: boolean): string {
  const sep = windows ? "\\" : "/";
  const short = shortenHome(dir.replace(/[\\/]+$/, ""), home);
  return short.endsWith(sep) ? short : `${short}${sep}`;
}
