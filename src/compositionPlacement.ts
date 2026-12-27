// Where to show the text being composed with an IME.
//
// xterm puts `.composition-view` at the cursor, so a long composition overflows to the right. It is moved
// left only when it would overflow: `min(cursor x, terminal width − preview width)`. If it is wider than
// the terminal, it sits at 0 and hides its start, keeping what is being typed visible.
//
// The CSS keeps `left: var(--argotty-composition-left, 0px) !important`. The variable is set on the parent
// (`.xterm-helpers`), because changing the preview's own style would retrigger the MutationObserver that
// watches it.

import type { Terminal } from "@xterm/xterm";

export const COMPOSITION_LEFT_VAR = "--argotty-composition-left";

export interface CompositionPlacementInput {
  /** The `left` (px) xterm set inline, i.e. the cursor's x. */
  cursorLeft: number;
  /** Width of the preview measured at the left edge (px), capped at the terminal width. */
  viewWidth: number;
  /** Width of the terminal (`.xterm-helpers`) (px). */
  containerWidth: number;
}

/** The preview's `left` (px): the cursor position if it fits, else right-aligned, else 0. */
export function compositionLeft({ cursorLeft, viewWidth, containerWidth }: CompositionPlacementInput): number {
  if (!Number.isFinite(cursorLeft) || !(containerWidth > 0)) return 0;
  const room = containerWidth - viewWidth;
  if (room <= 0) return 0;
  return Math.max(0, Math.min(cursorLeft, room));
}

/** How far to scroll the preview to its end (px); 0 if it fits, i.e. shown from the start. */
export function compositionScrollLeft(scrollWidth: number, clientWidth: number): number {
  return Math.max(0, scrollWidth - clientWidth);
}

/** Call once right after opening the terminal. Repositions whenever the preview's content or position changes. */
export function installCompositionPlacement(terminal: Terminal): void {
  const helpers = terminal.textarea?.parentElement;
  const view = helpers?.querySelector<HTMLElement>(".composition-view");
  if (!helpers || !view) return;

  const place = (): void => {
    if (!view.classList.contains("active")) return;
    // Reset to the left edge before measuring: shifted right, it would wrap in the remaining width and
    // measure narrow.
    helpers.style.setProperty(COMPOSITION_LEFT_VAR, "0px");
    const left = compositionLeft({
      cursorLeft: Number.parseFloat(view.style.left),
      viewWidth: view.offsetWidth,
      containerWidth: helpers.clientWidth,
    });
    helpers.style.setProperty(COMPOSITION_LEFT_VAR, `${left}px`);
    // If it does not fit on one line, show the end (`scrollLeft` is not an attribute, so the observer does
    // not fire).
    view.scrollLeft = compositionScrollLeft(view.scrollWidth, view.clientWidth);
  };

  new MutationObserver(place).observe(view, {
    attributes: true,
    attributeFilter: ["style", "class"],
    childList: true,
    characterData: true,
    subtree: true,
  });
}
