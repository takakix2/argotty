// progress.ts: a thin line at the top of a pane while it is working (OSC 9;4).
//
// Like Ghostty's blue line (and indeterminate progress bars), it moves while something runs and goes
// away when it stops, so it is noticed from the corner of the eye without reading.
//
// The program itself sends it (OSC 9;4), so nothing is forgotten; Argotty only receives and draws.
// The line is drawn in the 5px gap at the top of the pane (padding-top of `.pane-body`, always
// reserved): it never overlaps text, and showing or hiding it does not change the terminal's row count,
// so nothing jumps. It is per pane, so you can tell which one is busy.
// Colour follows the OSC 9;4 state: blue for moving / value, red for error, yellow for paused.
// Removed after 15 seconds without an update, so a sender that dies without clearing leaves no line.
// With reduced motion (prefers-reduced-motion) it is lit, not animated (CSS).
// Claude Code sends it only to terminals on its list, so with Argotty it is used by your own prompt
// lines or tools.

import type { Terminal } from "@xterm/xterm";
import { parseProgress, progressColorOf, progressStyleOf, type Progress } from "./progressRules";
import { currentSettings } from "./themes";

const STALE_MS = 15_000;

function render(terminal: Terminal, p: Progress | null): void {
  const host = terminal.element?.closest(".pane-body");
  if (!host) return;
  let bar = host.querySelector<HTMLElement>(":scope > .pane-progress");
  if (!p || p.state === "clear") {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement("div");
    bar.className = "pane-progress";
    bar.setAttribute("role", "progressbar");
    bar.appendChild(document.createElement("div")).className = "pane-progress-fill";
    host.appendChild(bar);
  }
  bar.dataset.state = p.state;
  // Shape and colour (Settings → Terminal). Read at each draw, so a settings change applies from the next report.
  bar.dataset.style = progressStyleOf(currentSettings.progressStyle);
  bar.dataset.color = progressColorOf(currentSettings.progressColor);
  const fill = bar.firstElementChild as HTMLElement;
  if (p.value === null) {
    fill.style.width = "";
    bar.removeAttribute("aria-valuenow");
  } else {
    fill.style.width = `${p.value}%`;
    bar.setAttribute("aria-valuenow", String(p.value));
  }
}

/** Re-applies the current shape and colour to visible lines (on settings change, `applySettingsToAll` in
 *  `settings.ts`), rather than waiting for the next report, which would make a changed line look gone. */
export function restyleProgressBars(root: ParentNode = document): void {
  const style = progressStyleOf(currentSettings.progressStyle);
  const color = progressColorOf(currentSettings.progressColor);
  for (const bar of root.querySelectorAll<HTMLElement>(".pane-progress")) {
    bar.dataset.style = style;
    bar.dataset.color = color;
  }
}

/** Attach when a terminal is created (`session.ts`). OSC 9 is shared with the location (9;9) and
 *  notifications (text); only 9;4 is taken. */
export function installProgress(terminal: Terminal): void {
  let timer: number | undefined;
  terminal.parser.registerOscHandler(9, (data) => {
    const p = parseProgress(data);
    if (!p) return false;
    if (timer) clearTimeout(timer);
    render(terminal, p);
    if (p.state !== "clear") timer = window.setTimeout(() => render(terminal, null), STALE_MS);
    return true;
  });
}
