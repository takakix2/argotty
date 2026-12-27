// boardGit.ts: the board's tabs for changes, log and issues (read only). The board's own text stays in
// `board.ts`; this draws into `#board-git`. All text is set with `textContent`, since it comes from the
// repository or outside.
//
// The contents belong to the location of the pane the board follows. They reload when a tab is opened,
// the followed pane changes, the git numbers change (taken from `gitStatus.ts`, so git is not run twice)
// or reload is pressed. Issues need the network, so only on open and reload.
//
// Keys are as in lazygit (`boardKeys.ts`). Lists are rebuilt often while files change, so the selection is
// held by key (path, hash or issue number) rather than index, and focus stays on `#board-git`, since a
// focused row would be removed by the rebuild.

import { invoke } from "@tauri-apps/api/core";
import { sessions, activeSessionId } from "./session";
import { i18n } from "./i18n";
import { diffLineKind, issueCount, issueLineParts } from "./gitText";
import { flatRows, parentDirKey, treeRows, type TreeRow } from "./gitTree";
import { matchBoardKey, moveSelection, type BoardKey } from "./boardKeys";
import { clearSpaceSelection, handleSpaceKey, handleSpaceShortcut } from "./boardSpace";
import { chevron, fileIcon, folderIcon } from "./fileIcon";
import { SPACE_ON } from "./spaceGate";

// "space" is drawn by `boardSpace.ts` (#board-space); this file only shows / hides it and routes keys.
type View = "board" | "changes" | "log" | "issues" | "space";
type ListView = Exclude<View, "board" | "space">;

// Space is not shipped in release builds yet (`spaceGate.ts`): leave it out so keys cannot reach it either.
const VIEWS: readonly View[] = SPACE_ON ? ["board", "changes", "log", "issues", "space"] : ["board", "changes", "log", "issues"];
/** Reading surfaces (scroll only, no list selection). */
const isReading = (v: View): v is "board" | "space" => v === "board" || v === "space";
const surfaceOf = (v: View): string => (v === "board" ? "board-body" : v === "space" ? "board-space" : "board-git");

interface ChangedFile { path: string; added: number | null; deleted: number | null; untracked: boolean }
interface Text { text: string; truncated: boolean }
interface LogLine { graph: string; hash: string | null; refs: string; subject: string }
interface Issues { command: string | null; text: string; failed: boolean }

const MAX_KB = 200; // MAX_BYTES in `git_view.rs`
/** How far j / k move the detail (diff) view. */
const LINE_PX = 40;

let view: View = "board";

/** The one item opened from a list (diff / git show). While open, the list is not shown. */
let detail: { kind: "diff" | "show"; key: string } | null = null;
/** What the last drawing was about (pane, location, git numbers). Reload when it changes. */
let shownKey = "";
let issuesKey = "";
let loading = false;
/** A reload that arrived while loading (run once more afterwards, so keys that open / close are not dropped). */
let again = false;

/** The selected row's key per list, and its last position (if the key is gone, the row at that position). */
const selected: Record<ListView, string | null> = { changes: null, log: null, issues: null };
const selectedIndex: Record<ListView, number> = { changes: 0, log: 0, issues: 0 };
/** Whether "changes" is shown as a tree (remembered for this run only). */
let treeMode = true;
/** Keys of collapsed directories (`dir/`). */
const collapsed = new Set<string>();
/** Rows of the last drawn "changes" (`h` goes to the parent, `Enter` opens / closes a directory). */
let changeRows: TreeRow<ChangedFile>[] = [];

const el = (id: string): HTMLElement | null => document.getElementById(id);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function note(text: string): HTMLElement {
  return make("div", "git-note", text);
}

function button(cls: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = make("button", cls, text);
  b.type = "button";
  b.tabIndex = -1; // focus stays on #board-git (see the header)
  if (title) b.title = title;
  b.addEventListener("click", onClick);
  return b;
}

function bar(title: string, onBack: (() => void) | null, onReload: () => void, extra?: HTMLElement): HTMLElement {
  const b = make("div", "git-bar");
  if (onBack) b.appendChild(button("board-btn", i18n.t("board.git.back"), "", onBack));
  b.appendChild(make("span", "git-bar-title", title));
  if (extra) b.appendChild(extra);
  b.appendChild(button("board-btn", "↻", i18n.t("board.git.reload"), onReload));
  return b;
}

/** Diff text, colored per line. */
function diffPre(t: Text): HTMLElement {
  const pre = make("pre", "git-text");
  for (const line of t.text.split("\n")) {
    const kind = diffLineKind(line);
    const span = make("span", kind ? `git-${kind}` : undefined, `${line}\n`);
    pre.appendChild(span);
  }
  if (t.truncated) pre.appendChild(make("span", "git-meta", i18n.t("board.git.truncated", { n: String(MAX_KB) })));
  return pre;
}

function sessionFor(paneId: string): { cwd?: string; git?: unknown } | undefined {
  return sessions.get(paneId);
}

/** The key of what to draw for this pane (changes with the location or the git numbers). */
function keyFor(paneId: string): string {
  const s = sessionFor(paneId);
  return `${paneId}\u0000${s?.cwd ?? ""}\u0000${JSON.stringify(s?.git ?? null)}`;
}

function setTabs(paneId: string): void {
  const s = sessions.get(paneId);
  const changed = s?.git ? s.git.changed + s.git.untracked : 0;
  for (const tab of document.querySelectorAll<HTMLElement>(".board-tab")) {
    tab.classList.toggle("active", tab.dataset.view === view);
    tab.setAttribute("aria-selected", String(tab.dataset.view === view));
    const count = tab.querySelector<HTMLElement>(".board-tab-count");
    if (count && tab.dataset.view === "changes") count.textContent = changed ? String(changed) : "";
  }
}

function setIssueCount(n: number): void {
  const count = document.querySelector<HTMLElement>('.board-tab[data-view="issues"] .board-tab-count');
  if (count) count.textContent = n ? String(n) : "";
}

// ─── Selection ─────────────────────────────────────────────────────────────────────────────

/** The selectable things currently drawn (those with `data-key`). */
function selectable(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-key]")];
}

/** Draws the selection. If the key is gone, the row where it last was (none if there is no row). */
function paintSelection(host: HTMLElement, reveal: boolean): void {
  if (isReading(view) || detail) return;
  const items = selectable(host);
  const v = view;
  let i = selected[v] === null ? -1 : items.findIndex((x) => x.dataset.key === selected[v]);
  if (i < 0 && selected[v] !== null && items.length > 0) i = Math.min(selectedIndex[v], items.length - 1);
  selected[v] = i >= 0 ? items[i].dataset.key ?? null : null;
  if (i >= 0) selectedIndex[v] = i;
  items.forEach((x, j) => x.classList.toggle("selected", j === i));
  if (reveal && i >= 0) items[i].scrollIntoView({ block: "nearest" });
}

function select(key: string | null): void {
  const host = el("board-git");
  if (!host || isReading(view) || key === null) return;
  selected[view] = key;
  paintSelection(host, true);
}

/** Rebuilds, keeping focus and the scroll position (see the header). */
function replaceHost(host: HTMLElement, ...parts: Node[]): void {
  const hadFocus = host.contains(document.activeElement);
  const top = host.scrollTop;
  host.replaceChildren(...parts);
  host.scrollTop = top;
  if (hadFocus && document.activeElement !== host) host.focus({ preventScroll: true });
  paintSelection(host, false);
}

// ─── Lists and details ─────────────────────────────────────────────────────────────────────

function statOf(f: ChangedFile): HTMLElement {
  const stat = make("span", "git-stat");
  if (f.untracked) {
    stat.appendChild(make("span", "git-add", i18n.t("board.git.new")));
  } else if (f.added === null) {
    stat.textContent = i18n.t("board.git.binary");
  } else {
    stat.append(make("span", "git-add", `+${f.added}`), " ", make("span", "git-del", `−${f.deleted ?? 0}`));
  }
  return stat;
}

function openDiff(f: ChangedFile, paneId: string): void {
  detail = { kind: "diff", key: `${f.untracked ? "u" : "t"}${f.path}` };
  el("board-git")?.scrollTo({ top: 0 });
  void refresh(paneId, true);
}

function toggleDir(key: string, paneId: string): void {
  if (collapsed.has(key)) collapsed.delete(key);
  else collapsed.add(key);
  selected.changes = key;
  void refresh(paneId, true);
}

async function renderChanges(host: HTMLElement, cwd: string, paneId: string): Promise<void> {
  if (detail?.kind === "diff") {
    const [path, untracked] = [detail.key.slice(1), detail.key.startsWith("u")];
    const t = await invoke<Text | null>("git_file_diff", { cwd, path, untracked });
    replaceHost(
      host,
      bar(path, () => closeDetail(paneId), () => void refresh(paneId, true)),
      t ? diffPre(t) : note(i18n.t("board.git.failed")),
    );
    return;
  }
  const files = await invoke<ChangedFile[] | null>("git_changes", { cwd });
  if (!files) {
    changeRows = [];
    replaceHost(host, note(i18n.t("board.git.outside")));
    return;
  }
  changeRows = treeMode ? treeRows(files, collapsed) : flatRows(files);
  const list = make("div");
  if (files.length === 0) list.appendChild(note(i18n.t("board.git.clean")));
  for (const r of changeRows) {
    const row = button(r.kind === "dir" ? "git-row git-dir" : "git-row", "", "", () => {
      select(r.key);
      if (r.kind === "dir") toggleDir(r.key, paneId);
      else openDiff(r.file, paneId);
    });
    row.dataset.key = r.key;
    if (treeMode) row.style.paddingLeft = `calc(16px + ${r.depth} * 1.1em)`;
    if (r.kind === "dir") {
      row.append(
        make("span", "git-chevron", chevron(r.open)),
        make("span", "file-icon is-folder", folderIcon(r.open)),
        make("span", "git-path", r.name),
        make("span", "git-count", String(r.count)),
      );
      row.title = r.key;
    } else {
      // In tree view files also get a chevron-wide gap, so icons line up with folders at the same depth.
      const spacer = treeMode ? [make("span", "git-chevron")] : [];
      row.append(statOf(r.file), ...spacer, make("span", "file-icon", fileIcon(r.file.path)), make("span", "git-path", r.name));
      row.title = r.file.path;
    }
    list.appendChild(row);
  }
  const toggle = button("board-btn git-tree-toggle", i18n.t(treeMode ? "board.git.flat" : "board.git.tree"), i18n.t("board.git.tree_hint"), () => {
    toggleTree(paneId);
  });
  replaceHost(host, bar(cwd, null, () => void refresh(paneId, true), toggle), list);
}

async function renderLog(host: HTMLElement, cwd: string, paneId: string): Promise<void> {
  if (detail?.kind === "show") {
    const hash = detail.key;
    const t = await invoke<Text | null>("git_show", { cwd, hash });
    replaceHost(
      host,
      bar(hash, () => closeDetail(paneId), () => void refresh(paneId, true)),
      t ? diffPre(t) : note(i18n.t("board.git.failed")),
    );
    return;
  }
  const lines = await invoke<LogLine[] | null>("git_log", { cwd });
  if (!lines) {
    replaceHost(host, note(i18n.t("board.git.outside")));
    return;
  }
  const list = make("div");
  for (const l of lines) {
    const hash = l.hash;
    // Graph-only lines are not selectable (no `data-key`, so j / k skip them).
    const row = hash
      ? button("git-row", "", l.subject, () => {
          select(hash);
          detail = { kind: "show", key: hash };
          host.scrollTo({ top: 0 });
          void refresh(paneId, true);
        })
      : make("div", "git-row static");
    row.appendChild(make("span", "git-graph", l.graph));
    if (hash) {
      row.dataset.key = hash;
      row.appendChild(make("span", "git-hash", hash));
      if (l.refs) row.appendChild(make("span", "git-refs", `(${l.refs})`));
      row.appendChild(make("span", "git-subject", l.subject));
    }
    list.appendChild(row);
  }
  replaceHost(host, bar(cwd, null, () => void refresh(paneId, true)), list);
}

/** The issue list. The number at the start of a line is clickable and opens the web page (Rust builds the
 *  address from the settings and origin, `open_issue`). */
function issuesPre(text: string, cwd: string, host: HTMLElement): HTMLElement {
  const pre = make("pre", "git-text");
  for (const line of text.split("\n")) {
    const p = issueLineParts(line);
    if (!p) {
      pre.appendChild(document.createTextNode(`${line}\n`));
      continue;
    }
    const link = button("git-issue-link", p.label, "", () => {
      select(String(p.number));
      void invoke<boolean>("open_issue", { cwd, number: p.number })
        .then((opened) => {
          if (!opened && !host.querySelector(".git-issue-hint")) {
            host.insertBefore(make("div", "git-note git-issue-hint", i18n.t("board.issues.no_url")), host.children[1] ?? null);
          }
        })
        .catch((e) => console.warn("[board-git] open_issue", e));
    });
    link.dataset.key = String(p.number);
    pre.append(p.lead, link, `${p.rest}\n`);
  }
  return pre;
}

async function renderIssues(host: HTMLElement, cwd: string, paneId: string): Promise<void> {
  const r = await invoke<Issues>("board_issues", { cwd });
  const reload = (): void => { issuesKey = ""; void refresh(paneId, true); };
  if (!r.command) {
    setIssueCount(0);
    replaceHost(host, bar("", null, reload), note(i18n.t("board.issues.no_command")));
    return;
  }
  const parts: Node[] = [bar(r.command, null, reload)];
  if (r.failed) parts.push(note(i18n.t("board.issues.failed")));
  if (r.text.trim()) parts.push(issuesPre(r.text, cwd, host));
  else if (!r.failed) parts.push(note(i18n.t("board.issues.empty")));
  setIssueCount(r.failed ? 0 : issueCount(r.text));
  replaceHost(host, ...parts);
}

/** Draws the current tab. `force` reloads even if the key is unchanged. */
async function refresh(paneId: string, force = false): Promise<void> {
  const host = el("board-git");
  if (!host || isReading(view)) return;
  if (loading) {
    if (force) again = true;
    return;
  }
  const s = sessionFor(paneId);
  const cwd = s?.cwd;
  const key = keyFor(paneId);
  if (view === "issues") {
    if (!force && issuesKey === `${paneId}\u0000${cwd ?? ""}`) return;
    issuesKey = `${paneId}\u0000${cwd ?? ""}`;
  } else if (!force && key === shownKey) {
    return;
  }
  shownKey = key;
  if (!cwd) {
    replaceHost(host, note(i18n.t("board.git.outside")));
    return;
  }
  loading = true;
  if (!host.firstChild) host.replaceChildren(note(i18n.t("board.git.loading")));
  try {
    if (view === "changes") await renderChanges(host, cwd, paneId);
    else if (view === "log") await renderLog(host, cwd, paneId);
    else await renderIssues(host, cwd, paneId);
  } catch (e) {
    console.warn("[board-git]", e);
    replaceHost(host, note(i18n.t("board.git.failed")));
  } finally {
    loading = false;
  }
  if (again) {
    again = false;
    void refresh(paneId, true);
  }
}

function showView(next: View): void {
  if (view !== next) detail = null;
  view = next;
  el("board-body")?.classList.toggle("hidden", view !== "board");
  el("board-git")?.classList.toggle("hidden", isReading(view));
  el("board-space")?.classList.toggle("hidden", view !== "space");
  shownKey = "";
  if (view === "issues") issuesKey = "";
  const host = el("board-git");
  if (host && !isReading(view)) replaceHost(host, note(i18n.t("board.git.loading")));
  if (view === "space") void import("./cloudSpace").then((m) => m.requestSpaceSync());
}

function closeDetail(paneId: string): void {
  detail = null;
  void refresh(paneId, true);
}

function toggleTree(paneId: string): void {
  treeMode = !treeMode;
  void refresh(paneId, true);
}

// ─── Keys ──────────────────────────────────────────────────────────────────────────────────

let currentPane: () => string = () => activeSessionId;

/** Switches tabs and moves focus to that tab's surface (the body for the board, #board-git otherwise). */
function switchView(next: View, focus: boolean): void {
  showView(next);
  setTabs(currentPane());
  void refresh(currentPane(), true);
  if (focus) focusSurface();
}

function focusSurface(): void {
  el(surfaceOf(view))?.focus({ preventScroll: true });
}

/** Back to the terminal (the pane in use before the key: the active pane now, not the pinned one). */
function focusTerminal(): void {
  sessions.get(activeSessionId)?.terminal.focus();
}

/** Whether the board has focus. */
export function boardHasFocus(): boolean {
  return el("board")?.contains(document.activeElement) ?? false;
}

/** ⌘⇧G / Ctrl+Shift+G (from focusGit in `board.ts`, after the board opened): go to "changes" and focus it. */
export function focusChanges(): void {
  if (view !== "changes") switchView("changes", true);
  else focusSurface();
}

function scrollSurface(target: HTMLElement, key: BoardKey): void {
  const half = Math.max(LINE_PX, target.clientHeight / 2);
  const by: Partial<Record<BoardKey, number>> = { down: LINE_PX, up: -LINE_PX, halfDown: half, halfUp: -half };
  if (key === "first") target.scrollTo({ top: 0 });
  else if (key === "last") target.scrollTo({ top: target.scrollHeight });
  else if (by[key] !== undefined) target.scrollBy({ top: by[key] });
}

/** Opens the selected item (file → diff, directory → open / close, log → git show, issue → web). */
function openSelected(host: HTMLElement): void {
  const key = isReading(view) ? null : selected[view];
  if (key === null) return;
  const item = selectable(host).find((x) => x.dataset.key === key);
  item?.click();
}

/** `h` / ←: in the tree close an open directory, otherwise go to the parent directory. */
function backInList(paneId: string): void {
  if (view !== "changes" || !treeMode) return;
  const key = selected.changes;
  if (key === null) return;
  const row = changeRows.find((r) => r.key === key);
  if (row?.kind === "dir" && row.open) {
    toggleDir(key, paneId);
    return;
  }
  select(parentDirKey(key, changeRows));
}

function onKey(e: KeyboardEvent): void {
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
  // Copy, cut, paste, select all and delete in the space tab (with Ctrl / ⌘, which matchBoardKey does not read).
  if (view === "space" && handleSpaceShortcut(e)) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  const key = matchBoardKey(e);
  if (!key) return;
  const host = el("board-git");
  const body = el("board-body");
  if (!host || !body) return;
  const paneId = currentPane();
  const handled = ((): boolean => {
    if (key.startsWith("tab") && key.length === 4) {
      const v = VIEWS[Number(key.slice(3)) - 1];
      if (v) switchView(v, true); // key 5 does nothing when space is hidden
      return true;
    }
    if (key === "prevTab" || key === "nextTab") {
      const i = VIEWS.indexOf(view) + (key === "nextTab" ? 1 : -1);
      switchView(VIEWS[(i + VIEWS.length) % VIEWS.length], true);
      return true;
    }
    if (key === "escape") {
      if (view === "space" && clearSpaceSelection()) return true; // first press clears the selection, the second goes to the terminal
      if (detail) closeDetail(paneId);
      else focusTerminal();
      return true;
    }
    // The space tab handles its own selection and keys (`boardSpace.ts`; same tree parts as "changes").
    if (view === "space") return handleSpaceKey(key);
    // The board body and an opened item (diff / git show) are for reading: movement is scrolling.
    if (isReading(view) || detail) {
      if (key === "back" && detail) {
        closeDetail(paneId);
        return true;
      }
      if (key === "reload") {
        if (view !== "board") void refresh(paneId, true);
        return view !== "board";
      }
      scrollSurface(view === "board" ? body : host, key);
      return ["down", "up", "first", "last", "halfDown", "halfUp"].includes(key);
    }
    switch (key) {
      case "down": case "up": case "first": case "last":
        select(moveSelection(selectable(host).map((x) => x.dataset.key ?? ""), selected[view], key));
        return true;
      case "halfDown": case "halfUp": {
        const items = selectable(host);
        const step = Math.max(1, Math.floor(host.clientHeight / 2 / Math.max(1, items[0]?.offsetHeight ?? 20)));
        let k = selected[view];
        for (let n = 0; n < step; n++) k = moveSelection(items.map((x) => x.dataset.key ?? ""), k, key === "halfDown" ? "down" : "up");
        select(k);
        return true;
      }
      case "open":
        openSelected(host);
        return true;
      case "back":
        backInList(paneId);
        return true;
      case "toggleTree":
        if (view !== "changes") return false;
        toggleTree(paneId);
        return true;
      case "reload":
        if (view === "issues") issuesKey = "";
        void refresh(paneId, true);
        return true;
    }
    return false;
  })();
  if (handled) {
    e.preventDefault(); // so Enter does not also click a button
    e.stopPropagation();
  }
}

let lastPane = "";
/** From the tick in `board.ts` (every 500 ms while the board is open). A change of followed pane returns to
 *  the list. */
export function tickBoardGit(paneId: string): void {
  if (paneId !== lastPane) {
    lastPane = paneId;
    detail = null;
    issuesKey = "";
    selected.changes = selected.log = selected.issues = null;
  }
  setTabs(paneId);
  if (!isReading(view) && !detail) void refresh(paneId);
}

/** Once at startup. */
export function initBoardGit(pane: () => string): void {
  currentPane = pane;
  for (const tab of document.querySelectorAll<HTMLElement>(".board-tab")) {
    // If a click gave the button focus (leaving a ring), move it to the surface so keys still go to the board.
    // Engines that do not focus it (macOS WebKit) keep focus in the terminal, so leave it.
    tab.addEventListener("click", () => switchView((tab.dataset.view as View) ?? "board", boardHasFocus()));
  }
  // Surfaces that can take focus (here, not on the row buttons; see the header).
  for (const id of ["board-git", "board-body", "board-space"]) el(id)?.setAttribute("tabindex", "-1");
  el("board")?.addEventListener("keydown", onKey);
}
