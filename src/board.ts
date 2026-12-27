// board.ts: the board sidebar, which shows the section of `~/.argo/BOARD.md` belonging to the pane it
// follows. Reading, writing and rendering are in `src-tauri/src/board.rs`; sections and headings in
// `boardDoc.ts`.
//
// ⌘B (Ctrl+Shift+B on Windows / Linux) or a footer click toggles it. Width and open state are kept in
// state.toml (`uiState.ts`). It follows the active pane unless pinned to one.
//
// Headings are maintained even while the board is closed, because agents rely on their section existing.
// If someone wrote the file after it was read, Rust refuses (`conflict`) and this retries later.

import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { sessions, activeSessionId } from "./session";
import { currentSettings } from "./themes";
import { commitConfig } from "./configBus";
import { saveUiState, uiState } from "./uiState";
import { allPanes, paneLocation, refitAll, setBoardMenu, tabCount } from "./panes";
import { boardMinWidth, boardWidthFor, hideTabCounts, whereWidth, type TabRowSizes } from "./boardTabsFit";
import { boardPath, boardTarget, boardWhere, paneFraction } from "./boardLabel";
import { boardMarkdownFor, emptyMine, paneMarker, parseBoard, syncBoard, type LivePane } from "./boardDoc";
import { addCopyButtons, handleCopyClick } from "./boardCopy";
import { i18n } from "./i18n";
import { quietSizeFlash } from "./sizeReadout";
import { nextBoardFontSize } from "./boardFont";
import { drawMermaid, hasMermaid, mermaidSignature } from "./boardMermaid";
import { drawImages, handleImageClick, imagesChanged } from "./boardImage";
import { applyUIFont } from "./settings";
import { boardHasFocus, focusChanges, initBoardGit, tickBoardGit } from "./boardGit";
import { initBoardSpace } from "./boardSpace";
import { SPACE_ON } from "./spaceGate";
import { tickHandoff } from "./boardHandoff";
import { offerGuide } from "./boardGuide";
import { boardIntro, introSignature } from "./boardIntro";

interface BoardDocView {
  text: string;
  stamp: string;
  path: string;
}

const TICK_MS = 500;
const MIN_WIDTH = 240;

let pinned: string | null = null;
let text = "";
let stamp: string | null = null; // stamp at the last read / write (null = read again)
let filePath = "";
let lastSig = "";
let shownMarkdown: string | null = null;
let shownId: string | null = null;
let busy = false;
let home: string | undefined;
/** This launch's seat (`slot` in `board.rs`). Headings are not touched until it is known: a wrong seat would
 *  close other launches' sections. */
let slot: number | null = null;
/** Whether this launch has emptied its own sections (`emptyMine`, once, the first time headings are fixed). */
let emptiedAtLaunch = false;

const el = (id: string): HTMLElement | null => document.getElementById(id);

/** Upper limit that leaves room for the terminal (same as dragging the edge). */
const widthCap = (): number => Math.max(MIN_WIDTH, window.innerWidth - 200);

/** Measures how the tab row's width is made up (`boardTabsFit.ts`). Null when the board is hidden.
 *  To measure while counts are hidden, they are unhidden only during the measurement (same task, never painted). */
function tabRowSizes(board: HTMLElement): TabRowSizes | null {
  const row = el("board-tabs");
  if (!row || board.classList.contains("hidden")) return null;
  const hid = row.classList.contains("no-counts");
  row.classList.remove("no-counts");
  const cs = getComputedStyle(row);
  const kids = [...row.children].filter((k): k is HTMLElement => k instanceof HTMLElement && getComputedStyle(k).display !== "none");
  let fixed = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + (parseFloat(cs.columnGap) || 0) * Math.max(0, kids.length - 1);
  fixed += board.getBoundingClientRect().width - row.getBoundingClientRect().width; // board border and padding
  let counts = 0;
  for (const k of kids) {
    if (k.id === "board-where") {
      // Measured from its contents, because the element itself may be squeezed.
      const text = document.createRange();
      text.selectNodeContents(k);
      fixed += whereWidth(text.getBoundingClientRect().width);
      continue;
    }
    const count = k.querySelector<HTMLElement>(".board-tab-count");
    const c = count && count.textContent ? count.getBoundingClientRect().width + (parseFloat(getComputedStyle(count).marginLeft) || 0) : 0;
    counts += c;
    fixed += (k.classList.contains("board-tab") ? k.scrollWidth : k.getBoundingClientRect().width) - c;
    fixed += (parseFloat(getComputedStyle(k).marginLeft) || 0) + (parseFloat(getComputedStyle(k).marginRight) || 0);
  }
  row.classList.toggle("no-counts", hid);
  return { fixed: fixed + 1, counts }; // +1: so rounding does not cut it off by 1px
}

/** Applies the board width. Returns whether it changed (if so, refit the terminal columns). */
function apply(): boolean {
  const board = el("board");
  if (!board) return false;
  board.classList.toggle("hidden", !uiState.boardOpen);
  const sizes = tabRowSizes(board);
  minWidth = sizes ? boardMinWidth(sizes, MIN_WIDTH) : MIN_WIDTH;
  const width = boardWidthFor(uiState.boardWidth, minWidth, widthCap(), MIN_WIDTH);
  const before = board.style.width;
  board.style.width = `${width}px`;
  if (sizes) el("board-tabs")?.classList.toggle("no-counts", hideTabCounts(width, sizes));
  return board.style.width !== before;
}

/** Width at which the tab row fits as is (last measured). Dragging the edge does not go below it either. */
let minWidth = MIN_WIDTH;

/** Reapplies the width when the tab row's contents (counts, language) or size (UI font) change; once per frame. */
function watchTabRow(): void {
  const row = el("board-tabs");
  if (!row) return;
  let queued = false;
  const again = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (apply()) refitAll();
    });
  };
  new MutationObserver(again).observe(row, { subtree: true, childList: true, characterData: true });
  new ResizeObserver(again).observe(row);
  window.addEventListener("resize", again);
}

let pointerOverBoard = false;

/** Whether the pointer is over the open board; if so, font zoom applies to the board (`shortcuts.ts`). */
export function isPointerOverBoard(): boolean {
  return pointerOverBoard && uiState.boardOpen;
}

/** Enlarges / shrinks the board's font alone, or resets it to the UI font (`boardFont.ts`). */
export function adjustBoardFontSize(delta: number | "reset"): void {
  const next = nextBoardFontSize(currentSettings.boardFontSize, currentSettings.fontSize, delta);
  if (next === currentSettings.boardFontSize) return;
  currentSettings.boardFontSize = next;
  applyUIFont();
  commitConfig();
}

function installBoardZoom(): void {
  const board = el("board");
  if (!board) return;
  board.addEventListener("pointerenter", () => { pointerOverBoard = true; });
  board.addEventListener("pointerleave", () => { pointerOverBoard = false; });
  // Ctrl/⌘ + wheel (handled over the board only, so the browser does not zoom over the terminal).
  board.addEventListener(
    "wheel",
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      e.preventDefault();
      adjustBoardFontSize(e.deltaY < 0 ? 1 : -1);
    },
    { passive: false },
  );
}

/** Toggle (⌘B / Ctrl+Shift+B / footer click). */
export function toggleBoard(): void {
  // Closing while focus is in the board would leave keys going nowhere: give focus back to the terminal.
  if (uiState.boardOpen && boardHasFocus()) sessions.get(activeSessionId)?.terminal.focus();
  uiState.boardOpen = !uiState.boardOpen;
  // Toggling changes the terminal's columns, but the person did not resize it, so no `cols × rows`
  // readout (same as switching tabs). Dragging the edge is a resize and does show it.
  quietSizeFlash(300);
  saveUiState();
  apply();
  shownMarkdown = null; // redraw when reopened
  // The terminal's columns change. Refit now rather than next frame: otherwise one frame shows the old
  // picture stretched (or squeezed) to the new width. fit reads the size, so after apply() it sees the
  // new width. The rAF call is kept as a backstop (no-op if the size is the same).
  refitAll();
  requestAnimationFrame(refitAll);
  void tick();
}

/** ⌘⇧G / Ctrl+Shift+G: in the board, go back to the terminal; otherwise (opening it if closed) switch to
 *  "changes" and focus it. */
export function focusGit(): void {
  if (boardHasFocus()) {
    sessions.get(activeSessionId)?.terminal.focus();
    return;
  }
  if (!uiState.boardOpen) toggleBoard();
  focusChanges();
}

/** The current panes, as the headings written in the file (in tab order, then pane order). */
function livePanes(): LivePane[] {
  const manyTabs = tabCount() > 1;
  const panes = allPanes();
  // Same `i/n` as the footer (which of how many panes in that tab).
  const inTab = (tab: number): number => panes.filter((q) => q.tabNumber === tab).length;
  return panes.map((p) => {
    const cwd = sessions.get(p.id)?.cwd;
    const where = `${manyTabs ? `Shell ${p.tabNumber} ` : ""}${paneFraction(p.pane, inTab(p.tabNumber))}`;
    return { id: paneMarker(p.id, slot ?? 1), label: cwd ? `${where} ${boardPath(cwd, home)}` : where };
  });
}

/** Makes the headings match the current panes (writes only on change). */
async function keepHeadings(): Promise<void> {
  if (slot === null) return;
  const panes = livePanes();
  const sig = JSON.stringify(panes);
  const now = await invoke<string>("board_stamp");
  if (now === stamp && sig === lastSig) return;
  const doc = await invoke<BoardDocView | null>("board_load");
  if (!doc) return;
  filePath = doc.path;
  // A fresh launch starts its own sections empty (a previous launch's contents remained in restored panes
  // with the same id). Headings are not fixed until panes exist (`panes` empty), and neither is this.
  const ready = panes.length > 0;
  const base = emptiedAtLaunch || !ready ? doc.text : emptyMine(doc.text, slot);
  const next = syncBoard(base, panes, slot);
  if (next === doc.text) {
    text = doc.text;
    stamp = doc.stamp;
    lastSig = sig;
    if (ready) emptiedAtLaunch = true;
    return;
  }
  try {
    stamp = await invoke<string>("board_save", { text: next, expect: doc.stamp });
    text = next;
    lastSig = sig;
    if (ready) emptiedAtLaunch = true;
  } catch {
    // Someone (agent, editor) wrote after our read (`conflict`), or another writer held the lock (`busy`):
    // re-read and retry next time.
    stamp = null;
  }
}

/** "Which pane" shown at the right of the tab row, as `i/n` like the footer, `Shell N i/n` for another tab
 *  (`boardWhere`; empty = not shown). */
function paneWhere(id: string): string {
  const panes = allPanes();
  const p = panes.find((q) => q.id === id);
  if (!p) return "";
  const n = panes.filter((q) => q.tabNumber === p.tabNumber).length;
  const loc = paneLocation(id);
  return boardWhere(p.pane, n, loc && !loc.inActiveTab ? p.tabNumber : null, pinned !== null);
}

function setHeader(id: string): void {
  const w = el("board-where");
  const pin = el("board-pin");
  if (w) {
    // The pane is shown with the same glyph (◫) and i/n as the footer.
    const where = paneWhere(id);
    if (w.dataset.where !== where) {
      w.dataset.where = where;
      if (where) {
        const glyph = document.createElement("span");
        glyph.className = "pane-status-glyph";
        w.replaceChildren(glyph, document.createTextNode(where));
      } else {
        w.replaceChildren();
      }
    }
    // The file location is always the same (`~/.argo/BOARD.md`), so it is shown only on hover.
    w.title = filePath ? `${i18n.t("board.title")} · ${boardPath(filePath, home)}` : i18n.t("board.title");
  }
  if (pin) {
    pin.classList.toggle("active", pinned !== null);
    pin.title = i18n.t(pinned ? "board.unpin" : "board.pin");
  }
}

/** The pane the board currently shows (the pinned one if pinned). */
function currentPane(): string {
  return boardTarget(pinned, activeSessionId, (id) => paneLocation(id) !== null).id;
}

async function show(): Promise<void> {
  const t = boardTarget(pinned, activeSessionId, (id) => paneLocation(id) !== null);
  pinned = t.pinned;
  setHeader(t.id);
  tickBoardGit(t.id); // the changes / log / issues tabs (`boardGit.ts`)
  const md = boardMarkdownFor(text, paneMarker(t.id, slot ?? 1));
  // Also redraw when the intro's presence, version or language changes (even if the Markdown is the same).
  // Diagram (```mermaid) colors and text are baked into the SVG, so redraw on theme or size changes too.
  const key = `${md}\0${introSignature(currentSettings.boardIntro)}\0${hasMermaid(md) ? mermaidSignature() : ""}`;
  // Even with the same text, redraw if a displayed image file was rewritten.
  if (key === shownMarkdown && !(await imagesChanged())) return;
  const body = el("board-body");
  if (!body) return;
  const html = await invoke<string>("board_render", { markdown: md });
  // html is built by Rust, with raw HTML turned into text (`render` in `board.rs`).
  const content = document.createElement("div");
  content.className = "board-content";
  content.innerHTML = html;
  await drawMermaid(content, body); // ```mermaid into diagrams (`boardMermaid.ts`; no-op without any)
  await drawImages(content); // `![…](/…/a.png)` into pictures (`boardImage.ts`; no-op without any)
  addCopyButtons(content); // copy button on code blocks (`boardCopy.ts`)
  // An empty section shows the intro (name, version, main keys, tips; `boardIntro.ts`); off in settings shows
  // nothing.
  const marker = paneMarker(t.id, slot ?? 1);
  const section = parseBoard(text).sections.find((x) => x.id === marker && !x.closed);
  const intro = section?.body.trim() ? null : boardIntro(currentSettings.boardIntro, SPACE_ON);
  if (intro) content.append(intro);
  // Rewriting the same pane's section keeps the reading position (a different pane starts from the top).
  const keep = shownId === t.id ? body.scrollTop : 0;
  body.replaceChildren(content);
  body.scrollTop = keep;
  shownMarkdown = key;
  shownId = t.id;
}

async function tick(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await keepHeadings();
    // The handoff box (while a key is asked for): checked even when the board is closed (a request opens it).
    // Without the seat the marker is unknown.
    if (slot !== null) {
      const t = boardTarget(pinned, activeSessionId, (id) => paneLocation(id) !== null);
      await tickHandoff(paneMarker(t.id, slot), uiState.boardOpen, toggleBoard);
    }
    if (uiState.boardOpen) await show();
  } catch (e) {
    console.warn("[board]", e);
  } finally {
    busy = false;
  }
}

function installResize(): void {
  const edge = el("board-resize");
  const board = el("board");
  if (!edge || !board) return;
  edge.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { edge.setPointerCapture(e.pointerId); } catch { /* window events still follow */ }
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const right = board.getBoundingClientRect().right;
    const onMove = (ev: PointerEvent): void => {
      const max = Math.max(MIN_WIDTH, window.innerWidth - 200); // do not squash the terminal
      uiState.boardWidth = Math.round(Math.min(max, Math.max(Math.min(minWidth, max), right - ev.clientX)));
      apply();
      refitAll();
    };
    const done = (ev: PointerEvent): void => {
      try { edge.releasePointerCapture(ev.pointerId); } catch { /* already released */ }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      saveUiState();
      requestAnimationFrame(refitAll);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
  });
}

/** Once at startup (after the workspace is restored: before that, every section would be marked closed). */
export function initBoard(): void {
  void homeDir().then((h) => { home = h; lastSig = ""; }).catch(() => {});
  void invoke<number>("board_slot").then((k) => { slot = k; lastSig = ""; }).catch(() => { slot = 1; });
  apply();
  installResize();
  watchTabRow(); // width at which tab names are not cut off (`boardTabsFit.ts`)
  installBoardZoom(); // zoom over the board applies to the board's font
  initBoardGit(() => boardTarget(pinned, activeSessionId, (id) => paneLocation(id) !== null).id); // tabs
  if (SPACE_ON) initBoardSpace(); // the space tab
  else {
    // Not shipped in release builds yet (`spaceGate.ts`): remove the tab and its surface.
    document.querySelector('.board-tab[data-view="space"]')?.remove();
    el("board-space")?.remove();
  }
  setBoardMenu({ isOpen: () => uiState.boardOpen, toggle: toggleBoard }); // the menu

  // The header's "write instructions into this repo": asks first. On the space tab, the space's instructions.
  el("board-guide-btn")?.addEventListener("click", () => void offerGuide(currentPane()));

  el("board-pin")?.addEventListener("click", () => {
    // Stay on the pane shown at the moment of the click (click again to resume following).
    pinned = pinned ? null : activeSessionId;
    void tick();
  });
  el("board-close")?.addEventListener("click", () => toggleBoard());

  // Only http(s) links open in the external browser. Anything else (relative paths, javascript:, ...) goes nowhere.
  el("board-body")?.addEventListener("click", (e) => {
    if (handleCopyClick(e.target)) return;
    const a = (e.target as HTMLElement | null)?.closest("a");
    if (!a) {
      handleImageClick(e.target);
      return;
    }
    e.preventDefault();
    const href = a.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) void invoke("open_link", { url: href }).catch(console.error);
  });

  // A footer click toggles (the footer is created later by `paneFooter.ts`, so delegate).
  document.addEventListener("click", (e) => {
    if ((e.target as HTMLElement | null)?.closest("#pane-status")) toggleBoard();
  });

  window.setInterval(() => void tick(), TICK_MS);
  void tick();
}
