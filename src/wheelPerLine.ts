import type { Terminal } from "@xterm/xterm";

/**
 * Send mouse reports once per line.
 *
 * When an application captures the mouse (DECSET 1000 etc.), xterm.js reports one wheel event once, however many
 * lines it covers. For applications that do not capture it, the same event becomes one arrow key per line. So
 * one notch can scroll 1 line or 3 depending on the application's mode (some terminals send 3 reports per notch,
 * and an application that moves 1 line per report then crawls).
 *
 * The number of lines is computed like xterm.js does (`Viewport.getLinesScrolled`) and that many one-line
 * events are re-dispatched. xterm.js still builds the reports (position and encoding).
 */
export class WheelLines {
  private partial = 0;

  /** Number of lines this event covers (signed). The pixel fraction carries over to the next event. */
  lines(deltaY: number, deltaMode: number, rowHeight: number, rows: number): number {
    if (deltaY === 0) return 0;
    if (deltaMode === DOM_DELTA_LINE) return Math.trunc(deltaY);
    if (deltaMode === DOM_DELTA_PAGE) return Math.trunc(deltaY * rows);
    if (rowHeight <= 0) return 0;
    this.partial += deltaY / rowHeight;
    const whole = Math.trunc(this.partial);
    this.partial -= whole;
    // `Math.trunc` returns `-0` for an upward fraction.
    return whole === 0 ? 0 : whole;
  }
}

// `WheelEvent.DOM_DELTA_*`, as numbers because tests run without a DOM.
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;

/** Split the wheel of `terminal` into one line per event, only for applications that capture the mouse. */
export function installWheelPerLine(terminal: Terminal): void {
  const counter = new WheelLines();
  // The re-dispatched one-line events: passed straight to xterm.js.
  const ours = new WeakSet<WheelEvent>();

  terminal.attachCustomWheelEventHandler((ev) => {
    if (ours.has(ev)) return true;
    // For applications that do not capture the mouse (arrow keys) and for scrollback, xterm.js already
    // handles each line. xterm.js does not count Shift as vertical scrolling (horizontal).
    if (terminal.modes.mouseTrackingMode === "none" || ev.shiftKey) return true;

    const el = terminal.element;
    const rowHeight = el && terminal.rows > 0 ? el.clientHeight / terminal.rows : 0;
    const n = counter.lines(ev.deltaY, ev.deltaMode, rowHeight, terminal.rows);
    const target = ev.target;
    if (target) {
      for (let i = 0; i < Math.abs(n); i++) {
        const one = new WheelEvent("wheel", {
          deltaY: Math.sign(n),
          deltaMode: DOM_DELTA_LINE,
          clientX: ev.clientX,
          clientY: ev.clientY,
          bubbles: true,
          cancelable: true,
        });
        ours.add(one);
        target.dispatchEvent(one);
      }
    }
    // The original event is not reported (and must not scroll the page).
    ev.preventDefault();
    return false;
  });
}
