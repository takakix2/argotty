import { getCurrentWindow } from "@tauri-apps/api/window";
import { homeDir } from "@tauri-apps/api/path";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { activeSessionId, createSession, saveWorkspaceState, sessions } from "./session";
import { placeToShow, tabLabel, type TabLabel } from "./tabLabel";
import { SHIP_SVG } from "./shipIcon";
import { watchUpdate } from "./updateWatch";
import { startShellInNewPane } from "./ptySession";
import { addPaneTab, switchToTab, closeTabById, getPaneTabs, openActivePaneMenu, moveTab, tabMoveTarget } from "./panes";
import { openSettings } from "./settingsEntry";
import { closePaneMenu, isPaneMenuOpen, mountMenu } from "./paneMenu";
import { i18n } from "./i18n";
import { shortcutKeyMap } from "./shortcutsHelp";
import { isMac } from "./platform";
import type { TabMove } from "./tabOrder";
import { attentionOf, onAttentionChange } from "./attention";

// ─── Action icons on the tab bar (☰ / ⚙) ─────────────────
// Both are SVG. With one SVG and one font glyph (☰ U+2630 / ⚙ U+2699) their balance would be
// tuned by eye through font-size and break wherever the font differs. Same viewBox and size keep them
// balanced. `stroke="currentColor"` lets CSS (.tab-settings) decide the colour, so hover and themes
// apply. Both are static literals with no user input, so innerHTML is safe.
const ICON_PX = 14; // the stroke is 1.7/24×14 ≈ 1px, matching the window buttons (10px, 1px line)

const GEAR_SVG = `<svg viewBox="0 0 24 24" width="${ICON_PX}" height="${ICON_PX}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

const MENU_SVG = `<svg viewBox="0 0 24 24" width="${ICON_PX}" height="${ICON_PX}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18"/></svg>`;

// The + uses the same size and stroke as ☰ ⚙ (a text "+" varies in weight with the font).
const PLUS_SVG = `<svg viewBox="0 0 24 24" width="${ICON_PX}" height="${ICON_PX}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 4v16M4 12h16"/></svg>`;

// ─── Tab names (the location of the tab's active pane, `tabLabel.ts`) ────────
/** The home directory, for shortening to `~`. Asked once on first render; names are repainted when it arrives. */
let home: string | undefined;
let homeAsked = false;
function askHomeOnce(): void {
  if (homeAsked) return;
  homeAsked = true;
  homeDir()
    .then((h) => {
      home = h;
      updateTabLabels();
    })
    .catch(() => {}); // if it cannot be asked, the full path is shown
}

/** The directory each tab showed last, by tab id (`placeToShow`). Kept here because the tab bar is rebuilt
 *  often. */
const shownPlace = new Map<string, string>();

/** Repaints when a label can change with no event (`placeToShow`). One timer, set to the earliest such time. */
let repaintTimer: number | undefined;
let repaintDue = Infinity;
function repaintAt(at: number, now: number): void {
  if (at >= repaintDue) return;
  window.clearTimeout(repaintTimer);
  repaintDue = at;
  repaintTimer = window.setTimeout(() => {
    repaintDue = Infinity;
    updateTabLabels();
  }, Math.max(0, at - now) + 20);
}

type LabelledTab = { id: string; number: number; sessionId: string; sessionIds: string[] };

function labelOf(tab: LabelledTab): TabLabel & { full: string } {
  const session = sessions.get(tab.sessionId);
  const now = performance.now();
  const place = placeToShow(session?.cwd, shownPlace.get(tab.id), session?.placeAskedAt, now);
  if (place.cwd) shownPlace.set(tab.id, place.cwd);
  if (place.repaintAt !== undefined) repaintAt(place.repaintAt, now);
  return { ...tabLabel(place.cwd, tab.number, home, place.waiting, getPaneTabs().length === 1), full: place.cwd ?? "" };
}

function paintLabel(tabEl: HTMLElement, tab: LabelledTab): void {
  const { text, ship, full } = labelOf(tab);
  const textEl = tabEl.querySelector<HTMLElement>(".tab-label-text");
  if (textEl && textEl.textContent !== text) textEl.textContent = text;
  // While the location is unknown, a ship is shown (`shipIcon.ts`). With empty text the whole name box is
  // hidden, so the ship is centred.
  const shipEl = tabEl.querySelector<HTMLElement>(".tab-ship");
  const shipGivesWay = !!shipEl && !shipEl.hidden && !ship; // the ship was on screen and the name replaces it
  if (shipEl) shipEl.hidden = !ship;
  const labelEl = tabEl.querySelector<HTMLElement>(".tab-label");
  if (labelEl) labelEl.hidden = text === "";
  if (shipGivesWay) labelEl?.classList.add("arrived"); // fades in (CSS)
  // The left side may be cut with `…`; hovering shows the whole path.
  tabEl.title = full || text;
  // A bell or notification rang in a pane that was not being watched (`attention.ts`), in any pane of the
  // tab. Hover shows the message.
  const note = tab.sessionIds.map((id) => attentionOf(id)).find((v) => v !== undefined);
  tabEl.classList.toggle("attention", note !== undefined);
  if (note) tabEl.title = `🔔 ${note}\n${tabEl.title}`;
}

// Repaints the labels when a notification mark changes (`attention.ts` does not import tabs, avoiding a cycle).
onAttentionChange(() => updateTabLabels());

/** Repaints names without rebuilding the tabs (on every `cd` and focus move: rebuilding would drop the
 *  mouse hover and pressed state). */
export function updateTabLabels(): void {
  const byId = new Map(getPaneTabs().map((t) => [t.id, t]));
  for (const el of document.querySelectorAll<HTMLElement>("#tab-bar .tab-item")) {
    const tab = el.dataset.tabId ? byId.get(el.dataset.tabId) : undefined;
    if (tab) paintLabel(el, tab);
  }
}

// ─── Update mark (a dot on ⚙) ──────────────────
/** Whether a newer version exists (`update-changed` from `updater.rs`). Kept here so the mark survives
 *  rebuilding ⚙. */
let updateAvailable = false;
let updateWatched = false;
function watchUpdateOnce(): void {
  if (updateWatched) return;
  updateWatched = true;
  const apply = (v: { available: string | null }): void => {
    updateAvailable = !!v.available;
    document.querySelector(".tab-settings.tab-gear")?.classList.toggle("has-update", updateAvailable);
  };
  // Listen first, then ask — the other order loses a check that finishes in between (`updateWatch.ts`).
  void watchUpdate<{ available: string | null }>(
    (h) => listen<{ available: string | null }>("update-changed", (e) => h(e.payload)),
    () => invoke<{ available: string | null }>("update_status"),
    apply,
  );
}

// ─── Tab menu (right click: move the tab) ─────────────
// Dragging a tab moves the window, so tabs are reordered from this menu.
// The third column is the key shown beside the item (`shortcutKeyMap`); the two ends have none.
const TAB_MOVES: readonly (readonly [TabMove, () => string, string?])[] = [
  ["left", () => i18n.t("tab.menu.move_left"), "tabLeft"],
  ["right", () => i18n.t("tab.menu.move_right"), "tabRight"],
  ["first", () => i18n.t("tab.menu.move_first")],
  ["last", () => i18n.t("tab.menu.move_last")],
];

function showTabMenu(tabId: string, x: number, y: number): void {
  const menu = document.createElement("div");
  menu.className = "pane-menu";
  const keys = shortcutKeyMap(isMac());
  for (const [move, label, keyId] of TAB_MOVES) {
    const b = document.createElement("button");
    b.className = "pane-menu-item";
    const name = document.createElement("span");
    name.textContent = label();
    b.appendChild(name);
    if (keyId) {
      const kbd = document.createElement("kbd");
      kbd.className = "pane-menu-key";
      kbd.textContent = keys[keyId];
      b.appendChild(kbd);
    }
    b.disabled = tabMoveTarget(tabId, move) === null;
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (b.disabled) return;
      closePaneMenu();
      moveTab(tabId, move);
    });
    menu.appendChild(b);
  }
  mountMenu(menu, x, y);
}

// ─── Tab Bar Rendering ────────────────────────────────
// The tab bar lists tabs (= split trees). Panes are the contents of a tab and do not appear here
// (splitting does not add a tab).
export function renderTabBar(): void {
  const tabBar = document.getElementById("tab-bar");
  if (!tabBar) return;
  askHomeOnce();
  watchUpdateOnce();

  tabBar.innerHTML = "";

  // ── Frameless: the tab bar doubles as the title bar ──
  // Its empty space (between the tab strip and the actions, directly on #tab-bar) is a drag region for
  // moving the window. Buttons and tabs are children, so they are not dragged and keep working.
  // The window control chip is not inside the tab bar but in a fixed layer directly under body
  // (mountWindowControls in main.ts): the tab bar's backdrop-filter makes its own stacking context,
  // which would trap the chip under the settings overlay.
  tabBar.setAttribute("data-tauri-drag-region", "");

  // The tab strip scrolls horizontally in an inner container; +/☰/⚙ sit in a fixed area outside it,
  // so overflowing tabs do not push the action buttons off screen.
  const tabScroll = document.createElement("div");
  tabScroll.className = "tab-scroll";

  const paneTabs = getPaneTabs();
  for (const tab of paneTabs) {
    const tabEl = document.createElement("div");
    tabEl.className = `tab-item${tab.active ? " active" : ""}`;
    tabEl.role = "tab";
    tabEl.setAttribute("aria-selected", tab.active ? "true" : "false");
    tabEl.dataset.tabId = tab.id;

    // Tabs are not compressed (small tabs are hard to grab): all
    // tabs share the bar (CSS) and all show their location. CSS cuts the left side with `…` (rtl outside,
    // ltr inside) so the last directory name stays visible.
    const ship = document.createElement("span");
    ship.className = "tab-ship";
    ship.innerHTML = SHIP_SVG;
    ship.hidden = true;
    tabEl.appendChild(ship);
    const label = document.createElement("span");
    label.className = "tab-label";
    const labelText = document.createElement("span");
    labelText.className = "tab-label-text";
    labelText.dir = "ltr";
    label.appendChild(labelText);
    tabEl.appendChild(label);
    paintLabel(tabEl, tab);

    // Every tab has ×, shown only on hover (CSS); left on macOS, right elsewhere.
    if (paneTabs.length > 1) {
      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.textContent = "×";
      closeBtn.title = "Close tab";
      // It comes before `+` in the tab strip, so without this the first focusable element from the
      // second tab on would just become × (see the note on `+` below).
      closeBtn.tabIndex = -1;
      closeBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
        e.preventDefault();
        closeTabById(tab.id);
      });
      tabEl.appendChild(closeBtn);
    }

    // Press selects. Tabs fill the bar leaving no empty space, so press and move drags the window
    // (like a title bar). `startDragging` does nothing if released without moving.
    tabEl.addEventListener("pointerdown", (e) => {
      e.preventDefault(); // every button: the terminal keeps focus
      // Control+click is a right click on macOS: it is left to `contextmenu`.
      if (e.button !== 0 || (isMac() && e.ctrlKey)) return;
      switchToTab(tab.id);
      if (e.pointerType === "mouse") void getCurrentWindow().startDragging().catch(() => {});
    });

    tabEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      closePaneMenu();
      if (getPaneTabs().length > 1) showTabMenu(tab.id, e.clientX, e.clientY);
    });

    tabScroll.appendChild(tabEl);
  }

  tabBar.appendChild(tabScroll);

  // The + button stays at the right end of the tab strip (as in Chrome/Edge). Placed outside the
  // scrolling column it stays visible just right of the last tab even when tabs overflow.
  const addBtn = document.createElement("button");
  addBtn.className = "tab-add";
  addBtn.innerHTML = PLUS_SVG;
  addBtn.title = "New tab";
  // Out of the tab order. In DOM order `#tab-bar` comes before `#terminal-container` and tabs are
  // `<div>`s (not focusable), so `+` would be the page's first focusable element and could take the first
  // keys typed if the terminal's `focus()` did not stick. Tab is a key for the shell here, not DOM
  // navigation, so nothing is lost. The settings window is a normal form and keeps tab navigation.
  addBtn.tabIndex = -1;
  addBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    addTab().catch(console.error);
  });
  tabBar.appendChild(addBtn);

  // Fixed action area (does not scroll, always at the far right): only ☰/⚙.
  const actions = document.createElement("div");
  actions.className = "tab-actions";

  // ☰ pane menu (next to the settings button): a visible route to split / zoom / close.
  const paneMenuBtn = document.createElement("button");
  paneMenuBtn.className = "tab-settings tab-pane-menu";
  paneMenuBtn.innerHTML = MENU_SVG;
  // No title tooltip: the menu opens right under the button and a delayed tooltip would overlap it.
  // ☰ is self-explanatory; aria-label names it for screen readers.
  paneMenuBtn.setAttribute("aria-label", "Pane menu");
  paneMenuBtn.tabIndex = -1; // same reason as `+` (tab bar chrome comes before the terminal)
  paneMenuBtn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    // Toggle: pressing again closes it.
    if (isPaneMenuOpen()) {
      closePaneMenu();
      return;
    }
    const r = paneMenuBtn.getBoundingClientRect();
    // Dropped right-aligned under the right-end button (a large x lets showPaneMenu's clamp put it at
    // innerWidth - width - 8).
    openActivePaneMenu(window.innerWidth, r.bottom + 4, paneMenuBtn);
  });
  actions.appendChild(paneMenuBtn);

  // ⚙ settings button (right end)
  const settingsBtn = document.createElement("button");
  settingsBtn.className = `tab-settings tab-gear${updateAvailable ? " has-update" : ""}`;
  settingsBtn.innerHTML = GEAR_SVG;
  settingsBtn.title = "Settings";
  settingsBtn.tabIndex = -1; // same as above
  // `click`, not `pointerdown`, so Enter and Space work too.
  settingsBtn.addEventListener("click", (e) => {
    e.preventDefault();
    openSettings(); // separate window (settingsEntry.ts)
  });
  actions.appendChild(settingsBtn);

  tabBar.appendChild(actions);
}

// ─── Tab Operations ───────────────────────────────────
export async function addTab(): Promise<void> {
  // Note the source pane before adding the tab: `addPaneTab` brings the new tab forward, changing the viewed pane.
  const from = activeSessionId || undefined;
  const session = await createSession();
  addPaneTab(session);

  await startShellInNewPane(session, saveWorkspaceState, { kind: "new", from });

  saveWorkspaceState(); // addPaneTab redraws the tab bar
}
