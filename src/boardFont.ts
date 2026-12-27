// boardFont.ts: the board's own font size.
//
// With `boardFontSize` 0 (default) the board follows the terminal's font size (people who type
// there have already set it comfortably), times 0.8: full-width characters are 1em wide (half-width
// 0.6em) and the line height is 1.6, so the same size looks bigger than in the terminal. With a value,
// only the board uses it. The board is not fixed-size chrome (it is flowing Markdown), so a much wider
// range than the UI is allowed. The guide box uses this size too.
// It is changed on the board with the usual zoom (Ctrl/⌘ + = / - / 0, Ctrl/⌘ + wheel), which does
// not touch the terminal's font.

export const BOARD_FONT_SIZE_MIN = 10;
export const BOARD_FONT_SIZE_MAX = 40;
/** Factor applied to the terminal font size when the board has no value. */
export const BOARD_FOLLOW_RATIO = 0.8;

function clamp(px: number): number {
  return Math.min(BOARD_FONT_SIZE_MAX, Math.max(BOARD_FONT_SIZE_MIN, Math.round(px)));
}

/** The board's own value (px). `null` = none (follow the terminal, `boardEffectivePx`). */
export function boardFontPx(boardFontSize: number | undefined): number | null {
  if (!boardFontSize || !Number.isFinite(boardFontSize) || boardFontSize <= 0) return null;
  return clamp(boardFontSize);
}

/** The size applied to the board (px): its own value, else 0.8 times the terminal's (clamped). */
export function boardEffectivePx(boardFontSize: number | undefined, terminalPx: number): number {
  return boardFontPx(boardFontSize) ?? clamp((Number.isFinite(terminalPx) && terminalPx > 0 ? terminalPx : 14) * BOARD_FOLLOW_RATIO);
}

/** The value to remember after zooming. `reset` is 0 (back to the terminal's). Without a value it starts from
 *  the current terminal size. */
export function nextBoardFontSize(boardFontSize: number | undefined, terminalPx: number, delta: number | "reset"): number {
  if (delta === "reset") return 0;
  const from = boardEffectivePx(boardFontSize, terminalPx);
  return clamp(from + delta);
}

/** Board text and mark colours from the terminal scheme (`#board` in `styles.css`). The mark uses the cursor
 *  colour, else blue. */
export function boardColors(theme: { foreground?: string; cursor?: string; blue?: string }): { fg: string; accent: string } {
  return {
    fg: theme.foreground || "#E2E8F0",
    accent: theme.cursor || theme.blue || "#A3E635",
  };
}
