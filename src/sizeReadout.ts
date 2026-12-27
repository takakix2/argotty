// sizeReadout.ts — when a terminal's size changes, flash `87 × 24` in the middle of that pane.
//
// The size changes freely (window resize, splits, gutter drags, fonts), so showing it where and when it
// changes fits better than a permanent footer item (as in xterm / iTerm). The footer space stays free for
// plugins.
//
// The size signal jitters: a scrollbar appearing adds or removes a column, maximize / tiling animations
// send intermediate values, high-DPI fractions cross a column boundary, and the fit's result arrives as
// another change. So two measures:
//   1. show only once it settles (no further change for `SETTLE_MS`)
//   2. show nothing if it settled back to the previous size
//
// A separate module to avoid an import cycle (called from panes.ts).

const SETTLE_MS = 120;
const SHOW_MS = 900;

/** Nothing is shown right after startup or on a tab switch: nobody "changed the size", the terminal was
 *  only fitted for the first time or refitted after being hidden. */
let quietUntil = 0;

/** Show nothing until then (`ms` from now). */
export function quietSizeFlash(ms: number): void {
  quietUntil = Math.max(quietUntil, performance.now() + ms);
}

interface PaneSizeState {
  /** Last settled size (`cols × rows`), the baseline for comparing with what it was before the jitter. */
  settled?: string;
  settleTimer?: number;
  hideTimer?: number;
}

const states = new WeakMap<HTMLElement, PaneSizeState>();

function stateOf(pane: HTMLElement): PaneSizeState {
  let s = states.get(pane);
  if (!s) {
    s = {};
    states.set(pane, s);
  }
  return s;
}

/** The terminal of `pane` (`.pane-leaf`) became `cols × rows`. Flash it in the middle once it settles. */
export function flashPaneSize(pane: HTMLElement, cols: number, rows: number): void {
  const s = stateOf(pane);
  const size = `${cols} × ${rows}`;
  clearTimeout(s.settleTimer);
  s.settleTimer = window.setTimeout(() => {
    const before = s.settled;
    s.settled = size;
    // Startup, tab switch, hidden, or back to the same size: none of these is "the size changed".
    if (performance.now() < quietUntil) return;
    if (before === undefined || before === size) return;
    if (!pane.isConnected || pane.offsetParent === null) return;
    show(pane, s, size);
  }, SETTLE_MS);
}

function show(pane: HTMLElement, s: PaneSizeState, size: string): void {
  let el = pane.querySelector<HTMLElement>(":scope > .size-overlay");
  if (!el) {
    el = document.createElement("div");
    el.className = "size-overlay";
    pane.appendChild(el);
  }
  el.textContent = size;
  el.classList.add("show");
  clearTimeout(s.hideTimer);
  const shown = el;
  s.hideTimer = window.setTimeout(() => shown.classList.remove("show"), SHOW_MS);
}
