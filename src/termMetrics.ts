// termMetrics.ts: terminal line height and scrollback length. Imports nothing (tests load it alone).
//
// Line height (xterm's `lineHeight`, a cell height factor): 1.0-2.0, default 1.0.
// Scrollback (xterm's `scrollback`): from a list, default 10,000. xterm's default of 1,000 loses the
// start of long output. This is separate from the number of lines saved for a pane
// (`terminalPersistence.ts`).

export const LINE_HEIGHT_MIN = 1.0;
export const LINE_HEIGHT_MAX = 2.0;
export const SCROLLBACK_CHOICES = [1_000, 5_000, 10_000, 50_000, 100_000] as const;
export const SCROLLBACK_DEFAULT = 10_000;

/** Setting → line height for xterm (clamped to the range; non-numbers give 1.0). Rounded to 0.05 steps. */
export function lineHeightOf(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return LINE_HEIGHT_MIN;
  const c = Math.min(LINE_HEIGHT_MAX, Math.max(LINE_HEIGHT_MIN, n));
  return Math.round(c * 20) / 20;
}

/** Setting → scrollback for xterm (anything outside the choices gives the default), so a 0 or huge number
 *  typed into config.toml is not passed on. */
export function scrollbackOf(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return (SCROLLBACK_CHOICES as readonly number[]).includes(n) ? n : SCROLLBACK_DEFAULT;
}
