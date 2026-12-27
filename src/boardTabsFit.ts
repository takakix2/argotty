// boardTabsFit.ts: keeps the board's tab row from being truncated. Pure (the DOM is in `board.ts`).
//
// The board's minimum width is the width where the tab row fits as is (it grows with the UI font).
// If still not enough (a narrow window), the counts ("Changes 12") are hidden first; names are
// ellipsized last.

/** Room kept for the pane location at the right of the row: enough for `◫ 2/2`. A longer one (`Shell 3 2/2`) is
 *  cut, so that the board does not change width as the focus moves between tabs. */
const WHERE_MAX = 48;
export function whereWidth(content: number): number {
  return Math.min(Math.ceil(content), WHERE_MAX);
}

/** Widths (px) of the tab row. `fixed` is everything except counts (names, padding, location, right buttons,
 *  row and board edges), `counts` the counts alone. */
export type TabRowSizes = { fixed: number; counts: number };

/** The board's minimum width: the tab row fits with counts (not narrower than `floor`). */
export function boardMinWidth(sizes: TabRowSizes, floor: number): number {
  return Math.max(floor, Math.ceil(sizes.fixed + sizes.counts));
}

/** Whether to hide counts at this width (it does not fit with them). */
export function hideTabCounts(width: number, sizes: TabRowSizes): boolean {
  return width < Math.ceil(sizes.fixed + sizes.counts);
}

/** The width actually used: the larger of the chosen width and the minimum, but never widened past `cap`,
 *  which keeps the terminal from being squeezed out. */
export function boardWidthFor(chosen: number, min: number, cap: number, floor: number): number {
  return Math.max(floor, chosen, Math.min(min, cap));
}
