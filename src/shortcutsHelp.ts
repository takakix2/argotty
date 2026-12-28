// shortcutsHelp.ts: the keyboard shortcut list in Settings → Help (a display-only mirror).

import { isMac } from "./platform";
import { formatCombo, type KeyAction } from "./keymap";
import { keybindOverrides } from "./keybind";

// ─── Help panel: keyboard shortcut list ───────────
// The real wiring is in keymap.ts (tabs, copy/paste, zoom, settings) and panes.ts (split, focus,
// resize, close, zoom, rotate). This is a display-only mirror: keep just one, and update it when
// keys change.
/** The pane menu (`showPaneMenu` in `panes.ts`) takes the keys beside its items from here too, so there is no
 *  second copy. */
export function shortcutKeyMap(mac: boolean): Record<string, string> {
  return withOverrides(defaultKeyMap(mac), mac);
}

// Help rows that stand for one action → the action. With a `[keybind]` override its spelling is shown.
// Rows that group several actions (copy / paste / select all, font size, tab navigation, tab numbers) stay at
// the default.
const HELP_ACTION: Record<string, KeyAction> = {
  newTab: "newTab", closeT: "closeTab", settings: "openSettings", board: "toggleBoard", footer: "toggleFooter", focusGit: "focusGit", find: "find",
  tabLeft: "moveTabLeft", tabRight: "moveTabRight",
  splitR: "splitRight", splitD: "splitDown", closeP: "closePane", zoom: "zoomPane", rotate: "rotatePanes",
};

// Rows covering four directions (focus, resize): if any is overridden, show all four in ← → ↑ ↓ order.
const HELP_DIRECTIONS: Record<string, KeyAction[]> = {
  focus: ["focusPaneLeft", "focusPaneRight", "focusPaneUp", "focusPaneDown"],
  resize: ["resizePaneLeft", "resizePaneRight", "resizePaneUp", "resizePaneDown"],
};

function withOverrides(map: Record<string, string>, mac: boolean): Record<string, string> {
  const overrides = keybindOverrides();
  for (const [id, action] of Object.entries(HELP_ACTION)) {
    if (!overrides.has(action)) continue;
    const c = overrides.get(action);
    map[id] = c ? formatCombo(c) : "—";
  }
  for (const [id, actions] of Object.entries(HELP_DIRECTIONS)) {
    if (!actions.some((a) => overrides.has(a))) continue;
    const base = defaultDirectionPrefix(id, mac);
    map[id] = actions
      .map((a, i) => {
        if (!overrides.has(a)) return `${base}${"←→↑↓"[i]}`;
        const c = overrides.get(a);
        return c ? formatCombo(c) : "—";
      })
      .join(" / ");
  }
  // Help shows moving the tab as one row; with either key overridden, both are spelled out.
  if (overrides.has("moveTabLeft") || overrides.has("moveTabRight")) map.tabMove = `${map.tabLeft} / ${map.tabRight}`;
  return map;
}

/** The default modifiers of the four-direction rows (`Cmd+Opt+` etc., matching `defaultKeyMap`). */
function defaultDirectionPrefix(id: string, mac: boolean): string {
  if (id === "focus") return mac ? "Cmd+Opt+" : "Alt+";
  return mac ? "Cmd+Ctrl+" : "Shift+Alt+";
}

function defaultKeyMap(mac: boolean): Record<string, string> {
  return mac
    ? {
        splitR: "Cmd+D", splitD: "Cmd+Shift+D", focus: "Cmd+Opt+←↑↓→",
        resize: "Cmd+Ctrl+←↑↓→", closeP: "Cmd+W", zoom: "Cmd+Shift+Return",
        rotate: "Cmd+Opt+O", newTab: "Cmd+T", closeT: "Cmd+Shift+W",
        tabNav: "Cmd+Shift+] / [", tabMove: "Cmd+Shift+← / →", tabLeft: "Cmd+Shift+←", tabRight: "Cmd+Shift+→", tabNum: "Cmd+1…9", copy: "Cmd+C / V / A",
        fontZoom: "Cmd+ + / − / 0", settings: "Cmd+,", board: "Cmd+B", footer: "Cmd+J", focusGit: "Cmd+Shift+G", find: "Cmd+F",
      }
    : {
        splitR: "Alt+Shift+H", splitD: "Alt+Shift+V", focus: "Alt+←↑↓→",
        resize: "Shift+Alt+←↑↓→", closeP: "Alt+K", zoom: "Alt+Z",
        rotate: "Alt+O", newTab: "Ctrl+Shift+T", closeT: "Ctrl+Shift+W",
        tabNav: "Ctrl+PgDn / PgUp", tabMove: "Ctrl+Shift+PgUp / PgDn", tabLeft: "Ctrl+Shift+PgUp", tabRight: "Ctrl+Shift+PgDn", tabNum: "Alt+1…9", copy: "Ctrl+Shift+C / V / A",
        fontZoom: "Ctrl+ + / − / 0", settings: "Ctrl+,", board: "Ctrl+Shift+B", footer: "Ctrl+Shift+J", focusGit: "Ctrl+Shift+G", find: "Ctrl+Shift+F",
      };
}

/** Fills the Help rows with the per-OS key combos as <kbd> (no data-i18n, so applyTranslations
 *  leaves them alone). Once at init. The strings are our own constants, so this is safe. */
export function populateShortcutKeys(): void {
  const map = shortcutKeyMap(isMac());
  document.querySelectorAll<HTMLElement>(".shortcut-keys[data-shortcut]").forEach((el) => {
    const combo = map[el.dataset.shortcut ?? ""];
    if (!combo) return;
    el.replaceChildren();
    combo.split(" / ").forEach((seg, i) => {
      if (i > 0) el.append(document.createTextNode(" / "));
      const kbd = document.createElement("kbd");
      kbd.textContent = seg;
      el.append(kbd);
    });
  });

  // No diagnostics are collected here: the About section fills itself when opened (`initAbout`), so
  // opening settings does not run invokes and a GPU query for a box that is not visible.
}
