// panes.ts: tabs with recursively split panes.
//
// Each tab owns its split tree. `#terminal-container` holds one `.pane-tabroot` wrapper per
// tab and shows only the active one; the others are `display: none`, so their DOM and
// sessions stay alive across tab switches. One leaf is one ShellSession. The aim is tmux's
// window x pane model with native, prefix-less keys.

import { invoke } from "@tauri-apps/api/core";
import {
  sessions,
  setActiveSessionId,
  createSession,
  saveWorkspaceState,
  getTabCounter,
  setTabCounter,
  type ShellSession,
  type TabState,
} from "./session";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { reattachPtySession, startShellInNewPane } from "./ptySession";
import { isMac, isWindows } from "./platform";
import { dropText, isOutlined, quoteStyleFor } from "./fileDrop";
import { dropOnSpace, isOverSpace, markSpaceDrop } from "./boardSpace";
import { shortcutKeyMap } from "./shortcutsHelp";
import { resolvePaneShortcut, type PaneAction } from "./keymap";
import { keybindOverrides } from "./keybind";
import { currentSettings } from "./themes";
import { commitConfig } from "./configBus";
import { installCompositionPlacement } from "./compositionPlacement";
import { installStrayCompositionEndGuard } from "./strayCompositionEnd";
import { installClickToMove } from "./clickToMove";
import { installGitWatch } from "./gitStatus";
import { clearAttention } from "./attention";
import { installCopyOnSelect } from "./copyOnSelect";
import { installProgramCopyReset } from "./osc52";
import { loadWebGLAddon } from "./terminalSetup";
import { renderTabBar, updateTabLabels } from "./tabs";
import { movedIndex, type TabMove } from "./tabOrder";
import { flashPaneSize, quietSizeFlash } from "./sizeReadout";
import { dropTerminalBuffer } from "./terminalPersistence";
// Call i18n.t() each time a menu is opened; do not fold labels into module constants. A
// language switch happens before menus are rebuilt, so constants would keep the first language.
import { i18n } from "./i18n";
import {
  getHost,
  applySplitFrac,
  collectLeaves,
  firstLeaf,
  replaceChildInParent,
  type SplitDir,
  type LeafNode,
  type SplitNode,
  type PaneNode,
  type PaneTab,
} from "./paneTree";
import { renderPaneFooter } from "./paneFooter";
import { closePaneMenu, mountMenu, showClipboardMenu } from "./paneMenu";
import { installGutterDrag } from "./gutterDrag";
import { emitPluginEvent } from "./pluginEvents";

// Tree types and helpers live in `paneTree.ts`.
const tabs: PaneTab[] = [];
let activeTab: PaneTab | null = null;
let activeLeaf: LeafNode | null = null;
let zoomedLeaf: LeafNode | null = null;

function activeRoot(): PaneNode | null {
  return activeTab ? activeTab.root : null;
}

// ─── Leaf DOM ─────────────────────────────────────────
function makeLeaf(sessionId: string): LeafNode {
  // No operating chrome (operations go through the keymap). The active pane is shown by its
  // border and the footer.
  //
  // The header (number and title) exists so that split panes can be told apart at a glance:
  // some programs publish their session name only through OSC 2. It is shown only when more
  // than one pane is visible (not for a single pane or when zoomed), which CSS decides from
  // `.panes-multi` / `.has-zoom`; see `syncPanesMulti`.
  const el = document.createElement("div");
  el.className = "pane-leaf";

  const bar = document.createElement("div");
  bar.className = "pane-header";
  const header = document.createElement("span");
  header.className = "pane-title";
  bar.appendChild(header);
  el.appendChild(bar);

  const body = document.createElement("div");
  body.className = "pane-body";
  el.appendChild(body);

  const leaf: LeafNode = { kind: "leaf", el, body, header, sessionId, parent: null };

  // Click to focus, except on the in-pane search box (`search.ts`): focusLeaf gives focus to
  // the terminal, which would make the box impossible to type in.
  el.addEventListener("pointerdown", (e) => {
    if (e.target instanceof Element && e.target.closest("#search-box")) return;
    focusLeaf(leaf);
  }, true);

  // Right click opens the clipboard menu (copy / paste / select all), as terminal emulators do.
  // Pane operations (split / zoom / close) are on the tab bar's menu button (openActivePaneMenu).
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    closePaneMenu();
    focusLeaf(leaf);
    const session = sessions.get(leaf.sessionId);
    if (!session) return;
    showClipboardMenu(session, e.clientX, e.clientY);
  });

  // Long press (touch screen) opens the pane menu.
  let lpTimer: number | undefined;
  let lpX = 0;
  let lpY = 0;
  const cancelLp = () => {
    if (lpTimer) {
      clearTimeout(lpTimer);
      lpTimer = undefined;
    }
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    lpX = e.clientX;
    lpY = e.clientY;
    lpTimer = window.setTimeout(() => showPaneMenu(leaf, lpX, lpY), 500);
  });
  el.addEventListener("pointermove", (e) => {
    if (lpTimer && (Math.abs(e.clientX - lpX) > 10 || Math.abs(e.clientY - lpY) > 10)) cancelLp();
  });
  el.addEventListener("pointerup", cancelLp);
  el.addEventListener("pointercancel", cancelLp);

  return leaf;
}

function makeGutter(dir: SplitDir): HTMLElement {
  const g = document.createElement("div");
  g.className = `pane-gutter ${dir}`;
  return g;
}

function mountTerminalInLeaf(session: ShellSession, leaf: LeafNode): void {
  session.terminal.open(leaf.body);
  installCompositionPlacement(session.terminal); // put the composing text at the input position
  // Linux Mozc can send a "composition end" for a composition that never started, which
  // re-sends already committed text.
  installStrayCompositionEndGuard(session.terminal);
  // Click to move the cursor on the input line (Alt+click, or plain click when the shell emits OSC 133).
  session.unlistenFns.push(installClickToMove(session.terminal));
  // Ask git again for the footer when the prompt returns (OSC 133, `gitStatus.ts`).
  session.unlistenFns.push(installGitWatch(session.terminal, session));
  // Copy a finished selection to the clipboard and show how many characters (`copyOnSelect.ts`).
  session.unlistenFns.push(installCopyOnSelect(session.terminal));
  session.unlistenFns.push(installProgramCopyReset(session));
  // Flash cols x rows in the middle of the pane whenever the terminal is resized (close, split,
  // zoom, drag, window resize, font). Hooked on the terminal itself so no caller can be missed;
  // this runs once per session (`terminal.open`). See `sizeReadout.ts`.
  const resized = session.terminal.onResize(({ cols, rows }) => flashPaneSize(leaf.el, cols, rows));
  session.unlistenFns.push(() => resized.dispose());
  // WebGL is loaded by activateTab after the pane is visible: loading right after opening under
  // display:none fails because xterm's _coreBrowserService.mainDocument is not ready.
}

/** Sessions that already have WebGL loaded (loaded only once visible). */
const webglLoaded = new Set<string>();

/** Redraws the footer and pane headers from the current state (see `paneFooter.ts`). */
function updateFooter(): void {
  renderPaneFooter(activeRoot(), activeLeaf);
}

/** Refreshes the footer from outside (OSC handlers and the like). */
export function refreshFooter(): void {
  updateFooter();
  // Whenever the footer changes (focus moves etc.), the tab name (the active pane's directory) may too.
  updateTabLabels();
}

// ─── Focus ────────────────────────────────────────────
/** Mirrors "this tab has two or more panes" into `.panes-multi`, which shows the active border and
 *  the pane headers (`styles.css`).
 *
 *  A header takes one line of height, so call this after changing the tree and before refitting.
 *  Doing it only from `focusLeaf` (which runs after the refit) would leave a freshly split
 *  terminal, and its new shell, sized without the header. */
function syncPanesMulti(tab: PaneTab | null): void {
  if (tab) tab.wrapper.classList.toggle("panes-multi", collectLeaves(tab.root).length > 1);
}

export function focusLeaf(leaf: LeafNode): void {
  activeLeaf = leaf;
  if (activeTab) activeTab.activeLeaf = leaf;
  setActiveSessionId(leaf.sessionId);
  clearAttention(leaf.sessionId); // the pane has been seen, so clear its attention mark
  const leaves = collectLeaves(activeRoot());
  for (const l of leaves) {
    const isActive = l === leaf;
    l.el.classList.toggle("pane-active", isActive);
    const term = sessions.get(l.sessionId)?.terminal;
    // The active pane keeps an outline cursor when the window goes to the back, showing where
    // typing will land; xterm restores the blinking block on focus. Inactive panes show none.
    if (term) term.options.cursorInactiveStyle = isActive ? "outline" : "none";
    // Force the previously focused pane to blur. In WKWebView, when the textarea is not the
    // activeElement, terminal.blur() is a no-op and xterm keeps its `focus` state, so an
    // inactive pane goes on drawing a block cursor. Dispatching a synthetic blur on the helper
    // textarea runs xterm's blur handler.
    if (!isActive) {
      term?.blur();
      term?.textarea?.dispatchEvent(new FocusEvent("blur"));
    }
  }
  // The active border and headers appear only with two or more panes.
  syncPanesMulti(activeTab);
  const activeTerm = sessions.get(leaf.sessionId)?.terminal;
  activeTerm?.focus();
  updateFooter();
  updateTabLabels(); // the tab is named after the active pane's directory
}

type Dir4 = "left" | "right" | "up" | "down";

/** Moves focus to the spatially adjacent pane in the arrow direction. */
function focusDirection(dir: Dir4): void {
  if (!activeLeaf) return;
  const leaves = collectLeaves(activeRoot());
  if (leaves.length < 2) return;

  const a = activeLeaf.el.getBoundingClientRect();
  const ax = (a.left + a.right) / 2;
  const ay = (a.top + a.bottom) / 2;

  let best: LeafNode | null = null;
  let bestScore = Infinity;
  for (const leaf of leaves) {
    if (leaf === activeLeaf) continue;
    const r = leaf.el.getBoundingClientRect();
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;

    const inDir =
      (dir === "left" && r.right <= a.left + 1) ||
      (dir === "right" && r.left >= a.right - 1) ||
      (dir === "up" && r.bottom <= a.top + 1) ||
      (dir === "down" && r.top >= a.bottom - 1);
    if (!inDir) continue;

    const along = dir === "left" || dir === "right" ? Math.abs(cx - ax) : Math.abs(cy - ay);
    const cross = dir === "left" || dir === "right" ? Math.abs(cy - ay) : Math.abs(cx - ax);
    const score = along + cross * 2;
    if (score < bestScore) {
      bestScore = score;
      best = leaf;
    }
  }
  if (best) focusLeaf(best);
}

/** Moves the boundary of the active pane (the nearest split with a matching direction). */
function resizeActive(dir: Dir4): void {
  if (!activeLeaf) return;
  const wantDir: SplitDir = dir === "left" || dir === "right" ? "row" : "col";
  let node: PaneNode = activeLeaf;
  let split: SplitNode | null = null;
  while (node.parent) {
    if (node.parent.dir === wantDir) {
      split = node.parent;
      break;
    }
    node = node.parent;
  }
  if (!split) return;
  const delta = dir === "right" || dir === "down" ? 0.05 : -0.05;
  // Clamp the stored value to [0.1, 0.9] (not just the displayed one) so repeated presses cannot drift.
  split.frac = Math.max(0.1, Math.min(0.9, split.frac + delta));
  applySplitFrac(split);
  refitAll();
  saveWorkspaceState(); // persist keyboard resizes too
}

/** Leaves zoom (no-op when not zoomed). Call it whenever a zoomed pane is removed or hidden
 *  (close, tab switch), so `zoomedLeaf` does not dangle and `has-zoom` does not stick. */
function clearZoom(): void {
  if (!zoomedLeaf) return;
  zoomedLeaf.el.classList.remove("pane-zoomed");
  getHost()?.classList.remove("has-zoom");
  zoomedLeaf = null;
}

/** Temporarily maximizes / restores the active pane (like tmux prefix+z). */
function toggleZoom(): void {
  const host = getHost();
  if (!host || !activeLeaf) return;
  if (zoomedLeaf) {
    clearZoom();
  } else {
    if (!activeLeaf.parent) return; // nothing to zoom with a single pane
    activeLeaf.el.classList.add("pane-zoomed");
    host.classList.add("has-zoom");
    zoomedLeaf = activeLeaf;
  }
  refitAll();
  requestAnimationFrame(refitAll);
}

/** Swaps the active pane with its sibling. */
function rotateActive(): void {
  const leaf = activeLeaf;
  if (!leaf || !leaf.parent) return;
  const p = leaf.parent;
  [p.a, p.b] = [p.b, p.a];
  p.el.appendChild(p.a.el);
  p.el.appendChild(p.gutter);
  p.el.appendChild(p.b.el);
  p.frac = 1 - p.frac;
  applySplitFrac(p);
  refitAll();
  focusLeaf(leaf);
  saveWorkspaceState(); // persist the swap too
}

// ─── Context menu (right click / long press) ──────────
// Split / zoom / swap / close from a menu, reachable without knowing the key bindings (like
// tmux's display-menu).
/** Shows / hides the footer (from the menu). The terminal row count changes, so refit. */
export function toggleFooter(): void {
  currentSettings.footerVisible = !currentSettings.footerVisible;
  quietSizeFlash(300); // not a resize the person asked for, so no size flash
  commitConfig();
  updateFooter();
  requestAnimationFrame(refitAll);
}

/** "Open / close board" menu hook, passed in by `board.ts` at startup (importing board.ts here would be
 *  circular). */
type BoardMenu = { isOpen: () => boolean; toggle: () => void };
let boardMenu: BoardMenu | null = null;
export function setBoardMenu(b: BoardMenu): void {
  boardMenu = b;
}

function showPaneMenu(leaf: LeafNode, x: number, y: number, opener?: HTMLElement): void {
  closePaneMenu();
  focusLeaf(leaf);
  const multi = !!leaf.parent;

  const menu = document.createElement("div");
  menu.className = "pane-menu";

  // Close: the pane when there are two or more, otherwise its tab (the last tab is not closed).
  const canCloseTab = tabs.length > 1;
  // Show the key beside each item. The key table is the one Help lists (`shortcutsHelp.ts`);
  // splitting left or up has no key.
  const keys = shortcutKeyMap(isMac());
  const items: { label: string; fn: () => void; show: boolean; key?: string }[] = [
    { label: i18n.t("pane.menu.split_right"), fn: () => splitActive("row"), show: true, key: keys.splitR },
    { label: i18n.t("pane.menu.split_left"), fn: () => splitActive("row", true), show: true },
    { label: i18n.t("pane.menu.split_down"), fn: () => splitActive("col"), show: true, key: keys.splitD },
    { label: i18n.t("pane.menu.split_up"), fn: () => splitActive("col", true), show: true },
    { label: i18n.t("pane.menu.zoom"), fn: toggleZoom, show: multi, key: keys.zoom },
    { label: i18n.t("pane.menu.rotate"), fn: rotateActive, show: multi, key: keys.rotate },
    // The footer has no close button of its own, so offer this whether it is shown or hidden.
    {
      label: i18n.t(currentSettings.footerVisible ? "pane.menu.footer_hide" : "pane.menu.footer_show"),
      fn: toggleFooter,
      show: true,
      key: keys.footer, // lets people learn that it can be hidden
    },
    // Only while closed: an open board has its own close button. The key does both.
    {
      label: i18n.t("pane.menu.board_open"),
      fn: () => boardMenu?.toggle(),
      show: boardMenu !== null && !boardMenu.isOpen(),
      key: keys.board,
    },
    {
      label: i18n.t(multi ? "pane.menu.close_pane" : "pane.menu.close_tab"),
      fn: multi ? closeActivePane : () => { if (activeTab) closeTabById(activeTab.id); },
      show: multi || canCloseTab,
      key: multi ? keys.closeP : keys.closeT,
    },
  ];
  // Do not show an empty menu.
  if (!items.some((it) => it.show)) return;

  for (const it of items) {
    if (!it.show) continue;
    const b = document.createElement("button");
    b.className = "pane-menu-item";
    const name = document.createElement("span");
    name.textContent = it.label;
    b.appendChild(name);
    if (it.key) {
      const kbd = document.createElement("kbd");
      kbd.className = "pane-menu-key";
      kbd.textContent = it.key;
      b.appendChild(kbd);
    }
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePaneMenu();
      it.fn();
    });
    menu.appendChild(b);
  }

  mountMenu(menu, x, y, opener);
}

/** Opens the active pane's menu from the header's menu button (pressing `opener` again closes it). */
export function openActivePaneMenu(x: number, y: number, opener?: HTMLElement): void {
  if (!activeLeaf) return;
  showPaneMenu(activeLeaf, x, y, opener);
}

// ─── Refit (active tab only) ──────────────────────────
export function refitAll(): void {
  for (const leaf of collectLeaves(activeRoot())) {
    sessions.get(leaf.sessionId)?.fitAddon.fit();
  }
}

// ─── Tab operations ───────────────────────────────────
/** Tabs are numbered independently of pane session numbers, so splitting does not make the
 *  next tab's number jump. */
function nextTabNumber(): number {
  const used = new Set(tabs.map((t) => t.number));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

/** Opens `session` as a new tab with a single pane and activates it. */
export function addPaneTab(session: ShellSession): void {
  const host = getHost();
  if (!host) return;

  const wrapper = document.createElement("div");
  wrapper.className = "pane-tabroot";
  host.appendChild(wrapper);

  const leaf = makeLeaf(session.id);
  leaf.parent = null;
  wrapper.appendChild(leaf.el);

  const tab: PaneTab = {
    id: session.id,
    number: nextTabNumber(),
    wrapper,
    root: leaf,
    activeLeaf: leaf,
  };
  // New tabs go at the end (creation order). The number (lowest free one) is only a label and
  // is independent of position; inserting by number would put new tabs first.
  tabs.push(tab);

  mountTerminalInLeaf(session, leaf);
  activateTab(tab);
  // Redraw the tab bar here: activateTab switches the active tabroot but does not touch the
  // tab bar, and leaving that to callers gets forgotten (the new tab's content then appears
  // under the old tab).
  renderTabBar();
  requestAnimationFrame(() => {
    session.fitAddon.fit();
    session.terminal.focus();
  });
}

/** Loads a pane's WebGL addon once, keeping it on the session and wiring context loss. Shared
 *  by activateTab and splitActive. On context loss (auto-disposed) the reference and the loaded
 *  flag are dropped, which prevents a second dispose (it throws) when the tab closes and lets
 *  the addon be reattached on the next show. */
function ensurePaneWebGL(session: ShellSession): void {
  if (webglLoaded.has(session.id) || !session.terminal) return;
  const sid = session.id;
  const addon = loadWebGLAddon(session.terminal, () => {
    const s = sessions.get(sid);
    if (s) {
      s.webglAddon = undefined;
      // Not `unavailable`: it did load once. This is usually the context being reclaimed, which
      // calls for a different fix than "cannot load" (`rendererDiag.ts`).
      s.rendererStatus = "lost";
      // Only counts up: after reattaching, `rendererStatus` is `webgl` again, so this count is
      // the only trace that the context was ever lost.
      s.rendererLostCount = (s.rendererLostCount ?? 0) + 1;
    }
    webglLoaded.delete(sid);
  });
  session.webglAddon = addon ?? undefined;
  session.rendererStatus = addon ? "webgl" : "unavailable";
  webglLoaded.add(sid);
}

function activateTab(tab: PaneTab): void {
  clearZoom(); // has-zoom is global, so leave no zoom behind across tabs
  for (const t of tabs) t.wrapper.classList.toggle("active", t === tab);
  activeTab = tab;
  focusLeaf(tab.activeLeaf);
  // Only refitting hidden terminals, not a resize, so no size flash.
  quietSizeFlash(300);
  refitAll();
  // Load WebGL once visible (opening while hidden fails and falls back to canvas).
  requestAnimationFrame(() => {
    for (const leaf of collectLeaves(tab.root)) {
      const sess = sessions.get(leaf.sessionId);
      if (sess) ensurePaneWebGL(sess);
    }
    refitAll();
  });
}

/** Activates a tab by id (its pane tree is kept). */
export function switchToTab(id: string): void {
  const tab = tabs.find((t) => t.id === id);
  if (!tab || tab === activeTab) return;
  activateTab(tab);
  emitPluginEvent("tab", { number: tab.number });
  requestAnimationFrame(refitAll);
  renderTabBar();
  saveWorkspaceState();
}

/** Closes a tab, disposing every pane's session. The last tab is not closed. */
export function closeTabById(id: string): void {
  if (tabs.length <= 1) return;
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tab = tabs[i];

  clearZoom(); // leave no has-zoom / zoomedLeaf when the zoomed pane's tab closes
  for (const leaf of collectLeaves(tab.root)) disposeSession(leaf.sessionId);
  tab.wrapper.remove();
  tabs.splice(i, 1);

  if (activeTab === tab) {
    const next = tabs[Math.min(i, tabs.length - 1)];
    activateTab(next);
  }
  renderTabBar();
  saveWorkspaceState();
}

/** Where the tab would go (null: it cannot move that way). */
export function tabMoveTarget(id: string, move: TabMove): number | null {
  return movedIndex(tabs.findIndex((t) => t.id === id), tabs.length, move);
}

/** Moves a tab within the bar. Which tab is active does not change. */
export function moveTab(id: string, move: TabMove): void {
  const to = tabMoveTarget(id, move);
  if (to === null) return;
  const [tab] = tabs.splice(tabs.findIndex((t) => t.id === id), 1);
  tabs.splice(to, 0, tab);
  renderTabBar();
  saveWorkspaceState();
}

/** Moves the tab being viewed (Cmd+Shift+arrows / Ctrl+Shift+PgUp/PgDn). */
export function moveActiveTab(move: TabMove): void {
  if (activeTab) moveTab(activeTab.id, move);
}

/** Which tab and pane a session is in (used for board headings, `board.ts`). Numbers are counted
 *  from the current order each time, so they change on close or swap. `null` if the pane is gone. */
export function paneLocation(sessionId: string): { tabNumber: number; pane: number; inActiveTab: boolean } | null {
  for (const t of tabs) {
    const i = collectLeaves(t.root).findIndex((l) => l.sessionId === sessionId);
    if (i >= 0) return { tabNumber: t.number, pane: i + 1, inActiveTab: t === activeTab };
  }
  return null;
}

/** All panes in tab order, then pane order (the order of board sections). */
export function allPanes(): { id: string; tabNumber: number; pane: number }[] {
  return tabs.flatMap((t) =>
    collectLeaves(t.root).map((l, i) => ({ id: l.sessionId, tabNumber: t.number, pane: i + 1 })),
  );
}

/** Number of tabs (decides whether board headings include the tab number). */
export function tabCount(): number {
  return tabs.length;
}

/** The tabs. `sessionId` is the tab's active pane (a tab is named after that pane's directory). */
export function getPaneTabs(): { id: string; number: number; active: boolean; sessionId: string; sessionIds: string[] }[] {
  return tabs.map((t) => ({
    id: t.id, number: t.number, active: t === activeTab, sessionId: t.activeLeaf.sessionId,
    sessionIds: collectLeaves(t.root).map((l) => l.sessionId), // any pane in the tab can carry the attention mark
  }));
}

/** Closes the whole active tab (Ctrl+Shift+W / Cmd+Shift+W). */
export function closeActiveTab(): void {
  if (activeTab) closeTabById(activeTab.id);
}

/** Goes to the tab by number (Cmd+1-9 / Alt+1-9): 1-based, 9 is the last tab, a missing number does nothing. */
export function focusTabByNumber(n: number): void {
  const t = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
  if (t && t !== activeTab) switchToTab(t.id);
}

export function focusTabByOffset(delta: number): void {
  if (tabs.length < 2) return;
  const idx = tabs.findIndex((t) => t === activeTab);
  if (idx < 0) return;
  const next = (idx + delta + tabs.length) % tabs.length;
  switchToTab(tabs[next].id);
}

// ─── Persistence (tabs and split trees) ───────────────
type SNode =
  | { t: "leaf"; session: TabState }
  | { t: "split"; dir: SplitDir; frac: number; a: SNode; b: SNode };
interface STab { id: string; number: number; tree: SNode }
interface SWorkspace { v: 2; activeTabId: string; tabCounter: number; tabs: STab[] }

function serNode(n: PaneNode): SNode {
  if (n.kind === "leaf") {
    const s = sessions.get(n.sessionId);
    return {
      t: "leaf",
      session: {
        id: n.sessionId,
        tabNumber: s?.tabNumber ?? 1,
      },
    };
  }
  return { t: "split", dir: n.dir, frac: n.frac, a: serNode(n.a), b: serNode(n.b) };
}

/** The current workspace (every tab's split tree) in its localStorage form. */
export function serializeWorkspace(): SWorkspace {
  return {
    v: 2,
    activeTabId: activeTab?.id ?? "",
    tabCounter: getTabCounter(),
    tabs: tabs.map((t) => ({ id: t.id, number: t.number, tree: serNode(t.root) })),
  };
}

interface Mount { leaf: LeafNode; session: ShellSession }

/** Builds only DOM and sessions from an SNode, without opening terminals: they are opened after
 *  the DOM is in the document (opening detached leaves `_coreBrowserService.mainDocument`
 *  undefined and misfits). Leaves to mount are pushed to `mounts`. */
async function buildNode(sn: SNode, mounts: Mount[]): Promise<{ node: PaneNode; first: LeafNode }> {
  if (sn.t === "leaf") {
    const session = await createSession(sn.session);
    const leaf = makeLeaf(session.id);
    mounts.push({ leaf, session });
    return { node: leaf, first: leaf };
  }

  const a = await buildNode(sn.a, mounts);
  const b = await buildNode(sn.b, mounts);
  const splitEl = document.createElement("div");
  splitEl.className = `pane-split ${sn.dir}`;
  const gutter = makeGutter(sn.dir);
  splitEl.appendChild(a.node.el);
  splitEl.appendChild(gutter);
  splitEl.appendChild(b.node.el);

  const split: SplitNode = {
    kind: "split",
    el: splitEl,
    dir: sn.dir,
    a: a.node,
    b: b.node,
    gutter,
    parent: null,
    frac: sn.frac,
  };
  a.node.parent = split;
  b.node.parent = split;
  installGutterDrag(split, refitAll);
  applySplitFrac(split);
  return { node: split, first: a.first };
}

/** Restores the workspace from localStorage. Returns true if it did. */
export async function restoreWorkspace(): Promise<boolean> {
  const raw = localStorage.getItem("hsh-workspace");
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return false;
  }
  const host = getHost();
  if (!host) return false;

  // Normalize the old form (tabs: TabState[]) to the new one (tabs: STab[] with trees).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ws = parsed as any;
  if (!ws || !Array.isArray(ws.tabs) || ws.tabs.length === 0) return false;

  // Cold start check: if no saved session is still alive, the process was restarted, so do not
  // restore the tabs and start with one. After a WebView-only reload (process alive) the
  // sessions remain and are restored. The PTYs die with the app, so `pty_exists` tells them apart.
  const savedIds: string[] = [];
  const collectIds = (sn: SNode): void => {
    if (sn.t === "leaf") {
      if (sn.session?.id) savedIds.push(sn.session.id);
    } else {
      collectIds(sn.a);
      collectIds(sn.b);
    }
  };
  for (const entry of ws.tabs) {
    collectIds(entry.tree ?? { t: "leaf", session: entry }); // the old form (tabs: TabState[]) is treated as a leaf too
  }
  if (savedIds.length > 0) {
    const anyAlive = (
      await Promise.all(
        savedIds.map(
          async (id) =>
            await invoke<boolean>("pty_exists", { sessionId: id }).catch(() => false),
        ),
      )
    ).some(Boolean);
    if (!anyAlive) {
      // Real cold start: every saved screen buffer is a stale image from the old process. If a
      // new session id collides with an old one, restoreTerminalBuffer would draw the old
      // screen back, so clear them all first.
      //
      // Scan `sessionStorage`, where the buffers live. This is not for app restarts (it is empty
      // then anyway) but for the case where the webview survived while every native session
      // died, leaving the old screens in place. Scanning `localStorage` would find nothing and
      // silently turn the id-collision guard into a no-op.
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k?.startsWith("hsh-buffer-")) sessionStorage.removeItem(k);
      }
      return false; // main.ts then creates one new tab
    }
  }

  setTabCounter(ws.tabCounter ?? 0);

  for (const entry of ws.tabs) {
    const st: STab = entry.tree
      ? entry // new form
      : { id: entry.id, number: entry.tabNumber ?? 1, tree: { t: "leaf", session: entry } }; // old form

    const wrapper = document.createElement("div");
    wrapper.className = "pane-tabroot";
    host.appendChild(wrapper);

    const mounts: Mount[] = [];
    const { node, first } = await buildNode(st.tree, mounts);
    node.parent = null;
    wrapper.appendChild(node.el); // attach to the document first

    // Open the terminals and start the shells only after attaching. This reconnects to the PTY
    // with the same id (a webview-only reload with the process alive; `pty_open`). Layout and
    // reattach are independent: reattach knows only the session id and cols/rows. If it fails
    // the pane is kept (`reattachPtySession` writes what happened to the terminal).
    for (const m of mounts) {
      mountTerminalInLeaf(m.session, m.leaf);
      await reattachPtySession(m.session);
    }

    tabs.push({ id: st.id, number: st.number, wrapper, root: node, activeLeaf: first });
  }

  switchToTab(ws.activeTabId || tabs[0].id);
  return true;
}

// ─── Split ────────────────────────────────────────────
/** Splits the active pane. With `before`, the new pane goes first (left / top). */
export async function splitActive(dir: SplitDir, before = false): Promise<void> {
  const target = activeLeaf;
  if (!target || !activeTab) return;
  clearZoom(); // leave zoom first, or the zoom class would be left dangling

  const newSession = await createSession();
  const newLeaf = makeLeaf(newSession.id);

  const splitEl = document.createElement("div");
  splitEl.className = `pane-split ${dir}`;
  const gutter = makeGutter(dir);

  const parentEl = target.el.parentElement;
  if (!parentEl) return;
  parentEl.replaceChild(splitEl, target.el);
  const [first, second] = before ? [newLeaf, target] : [target, newLeaf];
  splitEl.appendChild(first.el);
  splitEl.appendChild(gutter);
  splitEl.appendChild(second.el);

  const splitNode: SplitNode = {
    kind: "split",
    el: splitEl,
    dir,
    a: first,
    b: second,
    gutter,
    parent: target.parent,
    frac: 0.5,
  };
  if (target.parent) replaceChildInParent(target.parent, target, splitNode);
  else activeTab.root = splitNode; // replace the tab's root
  target.parent = splitNode;
  newLeaf.parent = splitNode;
  // Apply 50/50 explicitly: an inline flex left on the target by an earlier resize or restore
  // would otherwise skew the ratio.
  applySplitFrac(splitNode);
  // Headers appear from the second pane and take a line, so set this before the refit and `pty_open` below.
  syncPanesMulti(activeTab);

  mountTerminalInLeaf(newSession, newLeaf);
  installGutterDrag(splitNode, refitAll);

  // Fit to the real size before hosting the new pane. A new xterm is 80x24 until fitted, and a
  // shell spawned at that size in a wider pane stays wedged there (wrong wrapping, extra prompt
  // lines). Wait a frame for the flex layout, then fit, so `pty_open` spawns at the right size.
  refitAll();
  await new Promise<void>((r) => requestAnimationFrame(() => r()));
  refitAll();

  await startShellInNewPane(newSession, saveWorkspaceState, {
    kind: "new",
    from: target.sessionId, // the pane that was split (for cwd `inherit`)
  });

  ensurePaneWebGL(newSession); // load WebGL once visible, as activateTab does
  refitAll();
  focusLeaf(newLeaf);
  saveWorkspaceState();
}

// ─── Close pane ───────────────────────────────────────
function disposeSession(id: string): void {
  const s = sessions.get(id);
  if (!s) return;
  invoke("pty_close", { sessionId: id }).catch(console.error);
  s.unlistenFns.forEach((fn) => fn());
  s.disposed = true;
  // Drop the closed pane's saved screen, or `hsh-buffer-<id>` stays as an orphan eating the
  // storage quota. Only reached when the person closes a pane or tab (nothing disposes on app
  // exit), so warm restore is unaffected.
  dropTerminalBuffer(id);
  // Leaving the WebGL addon to terminal.dispose()'s cascade throws (_store undefined) because
  // xterm is torn down first, and the tab cannot finish closing. Dispose it explicitly first,
  // swallow each dispose error separately, and always run the cleanup.
  try {
    s.webglAddon?.dispose();
  } catch (e) {
    console.warn("WebGL addon dispose failed (ignored):", e);
  } finally {
    try {
      s.terminal.dispose();
    } catch (e) {
      console.warn("Terminal dispose failed (ignored):", e);
    } finally {
      sessions.delete(id);
      webglLoaded.delete(id);
    }
  }
}

export function closeActivePane(): void {
  if (activeLeaf && activeTab) closeLeaf(activeLeaf, activeTab);
}

/** Closes one pane of a split (does nothing for a single-pane tab; close the tab instead).
 *  `tab` contains the leaf (its root is replaced if needed) and need not be active. */
function closeLeaf(leaf: LeafNode, tab: PaneTab): void {
  if (!leaf.parent) return;

  clearZoom(); // leave no has-zoom / zoomedLeaf behind

  const parent = leaf.parent;
  const sibling: PaneNode = parent.a === leaf ? parent.b : parent.a;
  const grand = parent.parent;

  const parentEl = parent.el.parentElement;
  if (parentEl) parentEl.replaceChild(sibling.el, parent.el);
  sibling.parent = grand;
  if (grand) {
    replaceChildInParent(grand, parent, sibling);
    // The sibling still carries the inline flex of its share within `parent`. Recompute it to
    // take over parent's share in `grand`, or a gap is left (three-way splits).
    applySplitFrac(grand);
  } else {
    tab.root = sibling; // the sibling becomes the tab's root
    // Now the tabroot's only child: override the flexGrow/Basis it had inside parent so it
    // fills the whole area.
    sibling.el.style.flexGrow = "1";
    sibling.el.style.flexBasis = "0";
  }

  disposeSession(leaf.sessionId);

  focusLeaf(firstLeaf(sibling));
  refitAll();
  requestAnimationFrame(refitAll);
  saveWorkspaceState();
}

/** Closes the pane of session `id` (its PTY child exited): the leaf in a split, or the tab if it
 *  has one pane. Other panes and tabs are untouched. For the very last pane the window is closed
 *  (like Terminal.app / iTerm; with a single window the app quits). */
export function closeSessionPane(id: string): void {
  const tab = tabs.find((t) => collectLeaves(t.root).some((l) => l.sessionId === id));
  if (!tab) return;
  const leaves = collectLeaves(tab.root);

  if (leaves.length > 1) {
    const leaf = leaves.find((l) => l.sessionId === id);
    if (leaf) closeLeaf(leaf, tab);
  } else if (tabs.length > 1) {
    closeTabById(tab.id);
  } else {
    saveWorkspaceState();
    void getCurrentWindow().close();
    return;
  }
  saveWorkspaceState();
}

// ─── Keybindings ──────────────────────────────────────
// The default keys (per-OS direct chords, no prefix) are in matchPaneDefault in `keymap.ts`, so
// they are looked up in the same table as the `[keybind]` overrides.

/** The pane of the current tab under a window point (CSS pixels), or `null` on a border or header. */
function leafAt(x: number, y: number): LeafNode | null {
  for (const leaf of collectLeaves(activeRoot())) {
    const r = leaf.el.getBoundingClientRect();
    if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return leaf;
  }
  return null;
}

/** Dropping files on the window inserts their paths into the pane under the pointer (rules in
 *  `fileDrop.ts`). The target is outlined while dragging; a drop outside any pane (tab bar, board)
 *  goes to the active pane. */
export function installFileDrop(): void {
  let marked: LeafNode | null = null;
  const mark = (leaf: LeafNode | null) => {
    if (marked === leaf) return;
    marked?.el.classList.remove("pane-drop-target");
    leaf?.el.classList.add("pane-drop-target");
    marked = leaf;
  };
  // Positions arrive in physical pixels (Tauri); convert to CSS pixels.
  const at = (p: { x: number; y: number }) => leafAt(p.x / devicePixelRatio, p.y / devicePixelRatio);

  // Dropping on the board's space tab (or its button) copies into the space instead of inserting a path.
  const overSpace = (p: { x: number; y: number }) => isOverSpace(p.x / devicePixelRatio, p.y / devicePixelRatio);
  const css = (p: { x: number; y: number }) => ({ x: p.x / devicePixelRatio, y: p.y / devicePixelRatio });

  let shown = false;
  const unmark = () => {
    shown = false;
    markSpaceDrop(false);
    mark(null);
  };
  // The page gets no pointer events during a drag from outside, so one of these means that it is over.
  for (const type of ["pointermove", "pointerdown"]) {
    window.addEventListener(type, () => shown && unmark(), { capture: true, passive: true });
  }

  void getCurrentWebview().onDragDropEvent((event) => {
    const e = event.payload;
    if (e.type === "enter" || e.type === "over") {
      if (!isOutlined(e.type)) return; // it may have left already
      shown = true;
      const space = overSpace(e.position);
      markSpaceDrop(space, css(e.position));
      mark(space ? null : (at(e.position) ?? activeLeaf));
      return;
    }
    unmark();
    if (e.type !== "drop" || e.paths.length === 0) return;
    if (overSpace(e.position)) {
      void dropOnSpace(e.paths, css(e.position));
      return;
    }
    const leaf = at(e.position) ?? activeLeaf;
    const session = leaf ? sessions.get(leaf.sessionId) : undefined;
    if (!leaf || !session) return;
    const { text, skipped } = dropText(e.paths, quoteStyleFor(session.ptyShell, isWindows()));
    if (skipped.length) console.warn("[fileDrop] not inserted (control characters in the path)", skipped);
    focusLeaf(leaf);
    if (text) session.terminal.paste(text); // same route as paste (bracketed paste, no Enter)
    session.terminal.focus();
  });
}

const PANE_DIR: Record<string, Dir4> = { Left: "left", Right: "right", Up: "up", Down: "down" };

function runPaneAction(a: PaneAction): void {
  if (a.startsWith("focusPane")) return focusDirection(PANE_DIR[a.slice("focusPane".length)]);
  if (a.startsWith("resizePane")) return resizeActive(PANE_DIR[a.slice("resizePane".length)]);
  switch (a) {
    case "splitRight": void splitActive("row"); return;
    case "splitDown": void splitActive("col"); return;
    case "closePane": closeActivePane(); return;
    case "zoomPane": toggleZoom(); return;
    case "rotatePanes": rotateActive(); return;
  }
}

export function installPaneKeybindings(): void {
  const mac = isMac();
  window.addEventListener(
    "keydown",
    (e) => {
      // Default keys are matchPaneDefault in `keymap.ts`; `[keybind]` in config.toml wins.
      const action = resolvePaneShortcut(e, mac, keybindOverrides());
      if (!action) return;
      runPaneAction(action);
      e.preventDefault();
      e.stopPropagation();
    },
    true, // capture: intercept before xterm sees it
  );
}
