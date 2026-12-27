// paneMenu.ts: the shared machinery of the context menus (show, fit, close) and the clipboard menu.
// The pane menu (`showPaneMenu`) stays in panes.ts because it depends heavily on pane state.

import { copySelection, pasteToTerminal } from "./clipboard";
import { i18n } from "./i18n";
import type { ShellSession } from "./session";

let paneMenuEl: HTMLElement | null = null;
/** Removes the outside-click / Esc watchers (on close). */
let unwatch: (() => void) | null = null;

/** Whether a menu is open (so the menu button can toggle, `tabs.ts`). */
export function isPaneMenuOpen(): boolean {
  return paneMenuEl !== null;
}

export function closePaneMenu(): void {
  paneMenuEl?.remove();
  paneMenuEl = null;
  unwatch?.();
  unwatch = null;
}

/** Attaches a built menu to body, fits it in the viewport and wires close on outside click / Esc.
 *  Shared by the pane and clipboard menus (the singleton is paneMenuEl). */
export function mountMenu(menu: HTMLElement, x: number, y: number, opener?: HTMLElement): void {
  document.body.appendChild(menu);
  const rect = menu.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - rect.width - 8);
  const py = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = `${Math.max(8, px)}px`;
  menu.style.top = `${Math.max(8, py)}px`;
  paneMenuEl = menu;

  // Close on outside click / Esc (registered next frame so it does not catch the opening event).
  // A press on the opening button (`opener`) does not count as outside: otherwise it would close here
  // and the button would reopen it at once. The button closes it itself.
  const mine = menu;
  requestAnimationFrame(() => {
    if (paneMenuEl !== mine) return; // closed before the next frame
    const onAway = (e: Event) => {
      const t = e.target as Node;
      if (mine.contains(t) || opener?.contains(t)) return;
      closePaneMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePaneMenu();
    };
    window.addEventListener("pointerdown", onAway, { capture: true });
    window.addEventListener("keydown", onKey);
    unwatch = () => {
      window.removeEventListener("pointerdown", onAway, { capture: true });
      window.removeEventListener("keydown", onKey);
    };
  });
}

/** The clipboard context menu (copy / paste / select all), on right click. Terminal output is
 *  read-only, so there is no Cut (as in iTerm and Terminal.app). */
export function showClipboardMenu(session: ShellSession, x: number, y: number): void {
  const hasSelection = !!(session.terminal.getSelection() || session.programCopied);

  const menu = document.createElement("div");
  menu.className = "pane-menu";

  const items: { label: string; fn: () => void; disabled: boolean }[] = [
    { label: i18n.t("pane.menu.copy"), fn: () => void copySelection(session), disabled: !hasSelection },
    { label: i18n.t("pane.menu.paste"), fn: () => void pasteToTerminal(session), disabled: false },
    { label: i18n.t("pane.menu.select_all"), fn: () => session.terminal.selectAll(), disabled: false },
  ];
  for (const it of items) {
    const b = document.createElement("button");
    b.className = "pane-menu-item";
    b.textContent = it.label;
    if (it.disabled) {
      b.disabled = true;
    } else {
      b.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        closePaneMenu();
        it.fn();
      });
    }
    menu.appendChild(b);
  }
  mountMenu(menu, x, y);
}
