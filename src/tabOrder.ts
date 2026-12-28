// tabOrder.ts: where a tab goes when it is moved from its menu. Pure, so it can be tested without the DOM.

export type TabMove = "left" | "right" | "first" | "last";

/** The new index of the tab at `index` among `count` tabs; null when it cannot move that way. */
export function movedIndex(index: number, count: number, move: TabMove): number | null {
  if (index < 0 || index >= count) return null;
  const to = move === "left" ? index - 1 : move === "right" ? index + 1 : move === "first" ? 0 : count - 1;
  return to === index || to < 0 || to >= count ? null : to;
}
