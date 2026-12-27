// boardSpace.ts: the "Space" tab of the board. It draws the listing from `cloudSpace.ts`; `boardGit.ts`
// shows the tab, and selection (`spaceSelection.ts`) and keys (`handleSpaceKey`) are here.
//
// The rows are the same tree as the changes tab (`gitTree.ts`), with a flat view as the alternative.
//
// - Pressing a row inserts its path into the current pane, as dropping a file does, without Enter.
// - ⤓ downloads a file that sync did not fetch on its own for being over 20 MB.
// - Files can be managed here (context menu, copy / cut / paste, dragging) because the app syncs this
//   folder itself. Copy goes to the OS clipboard; Cut is within the space only. The server has no move,
//   so a rename or move uploads the file again.
// - Empty folders exist only on this computer: sync carries files.
// - Usage (`spaceSort.ts`): a fill bar and sorting by name, size or age. Nothing is deleted automatically.
//
// All text is set with `textContent`: names come from other machines.

import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { activeSessionId, sessions } from "./session";
import { i18n } from "./i18n";
import { closePaneMenu, mountMenu } from "./paneMenu";
import {
  deleteSpaceItems,
  fetchSpaceItem,
  onSpaceView,
  refreshSpaceDirs,
  requestSpaceSync,
  type SpaceFailure,
  type SpaceItem,
  type SpaceView,
} from "./cloudSpace";
import { targetFolder, validSpaceName } from "./spaceName";
import { dropText, quoteStyleFor } from "./fileDrop";
import { isMac, isWindows } from "./platform";
import { clear, readFiles, writeFiles } from "tauri-plugin-clipboard-x-api";
import { errorText, spaceLog } from "./spaceLog";
import { insideSpace, keyPath, matchSpaceShortcut, pickAll, pickedRoots, pickOnClick, SUB, type Picked } from "./spaceSelection";
import { flatRows, parentDirKey, treeRows, type TreeDirRow, type TreeFileRow, type TreeRow } from "./gitTree";
import { moveSelection, type BoardKey } from "./boardKeys";
import { CLOUD_DOWNLOAD, chevron, fileIcon, folderIcon } from "./fileIcon";
import { elapsed, folderSizes, sortSpaceItems, SPACE_SORTS, spaceRootLabel, usageMeter, type SpaceSort } from "./spaceSort";
import { homeDir } from "@tauri-apps/api/path";
import { openSettings } from "./settingsEntry";

const el = (id: string): HTMLElement | null => document.getElementById(id);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(cls: string, text: string, title: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = make("button", cls, text);
  b.type = "button";
  b.tabIndex = -1;
  if (title) b.title = title;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return b;
}

export function humanSize(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

/** Insert text into the current pane (same path as paste: bracketed paste, no Enter). */
function insertIntoPane(text: string): void {
  const session = sessions.get(activeSessionId);
  if (!session || !text) return;
  session.terminal.paste(text);
  session.terminal.focus();
}

/** Full path on this machine of an item in the space (a file, or a folder `dir/`). */
function fullPath(rel: string): string {
  const sep = isWindows() ? "\\" : "/";
  const parts = rel.split("/").filter((p) => p !== "");
  return parts.length ? `${dir}${sep}${parts.join(sep)}` : dir;
}

/** Insert the full path of a space item, quoted the way the current pane's shell expects. */
function insertPath(rel: string): void {
  const session = sessions.get(activeSessionId);
  if (!session || !dir) return;
  const { text } = dropText([fullPath(rel)], quoteStyleFor(session.ptyShell, isWindows()));
  insertIntoPane(text);
}

/** Text per failure reason (keys are not composed, so the dictionary test finds the full strings and the type
 *  catches typos). */
const FAILURE_TEXT: Record<SpaceFailure, string> = {
  network: "board.space.error.network",
  unauthorized: "board.space.error.unauthorized",
  email_not_verified: "board.space.error.email_not_verified",
  quota_exceeded: "board.space.error.quota_exceeded",
  too_large: "board.space.error.too_large",
  invalid_path: "board.space.error.invalid_path",
  path_conflict: "board.space.error.path_conflict",
  not_text: "board.space.error.not_text",
  server: "board.space.error.server",
  local: "board.space.error.local",
};
/** Why the scan left something out (`Skipped::reason` in `space_fs.rs`). */
const SKIP_TEXT: Record<string, string> = {
  invalid_name: "board.space.skip.invalid_name",
  too_large: "board.space.skip.too_large",
  link: "board.space.skip.link",
  not_text: "board.space.skip.not_text",
  over_limit: "board.space.skip.over_limit",
  rebuilt: "board.space.skip.rebuilt",
};

let dir = "";
/** Show as a tree (this run only, like the "Changes" tab). */
let treeMode = true;
/** Sorting (this run only). The tree is shown only when sorting by name. */
let sortBy: SpaceSort = "name";
/** Content total per folder key (`dir/`), recounted on every draw. */
let dirSizes = new Map<string, number>();
/** Keys of closed folders (`dir/`). */
const collapsed = new Set<string>();
/** Folders that start closed (the app's settings), and the keys already closed once (not closed again: a
 *  folder the person opened stays open). */
const APP_DIR = "argotty/";
const defaulted = new Set<string>();
let rows: TreeRow<SpaceItem>[] = [];
/**
 * Key of the selection (file row: path; folder: `dir/`) and the last position.
 * The list is redrawn on every sync, so hold keys, not row numbers (as `boardGit.ts`).
 */
let selected: string | null = null;
let selectedIndex = 0;
/** Everything selected (`selected` is the key-driven cursor within it). With one item it equals `selected`. */
let picked: Picked = { keys: new Set(), anchor: null };
/** Keys of cut items (dimmed until pasted; within the space only). */
let cut = new Set<string>();
/** Key of the row being renamed and the half-typed name (kept here because every sync redraws). */
let renaming: { key: string; draft: string; placed?: boolean } | null = null;
/** Confirmation before deleting (shown above the tab). */
let confirming: { key: string; items: SpaceItem[]; text: string; dirs: string[] } | null = null;

function statusLine(v: SpaceView): string {
  if (v.status === "signed_out") return ""; // the header is empty; "Log in" is at the bottom right of the tab (`signInFoot`)
  if (v.status === "running") return i18n.t("board.space.syncing");
  if (v.status === "error") return i18n.t(FAILURE_TEXT[v.failure ?? "server"]);
  return i18n.t("board.space.used", { used: humanSize(v.used), quota: humanSize(v.quota) });
}

/** Fill level under the header (only when the limit is known; during a sync or after a failure, shows the
 *  last known values). */
function meter(v: SpaceView): HTMLElement | null {
  if (v.status === "signed_out") return null;
  const m = usageMeter(v.used, v.quota);
  if (!m) return null;
  const bar = make("div", `space-meter is-${m.level}`);
  bar.title = i18n.t("board.space.used", { used: humanSize(v.used), quota: humanSize(v.quota) });
  const fill = make("div", "space-meter-fill");
  fill.style.width = `${(m.frac * 100).toFixed(1)}%`;
  bar.appendChild(fill);
  return bar;
}

function ago(then: number): string {
  const { value, unit } = elapsed(then, Date.now());
  return new Intl.RelativeTimeFormat(i18n.getActiveLanguage(), { numeric: "auto" }).format(value, unit);
}

/** Sort names (keys written in full: `i18n.test.ts` checks both spelling and leftovers). */
const SORT_TEXT: Record<SpaceSort, string> = {
  name: "board.space.sort.name",
  size: "board.space.sort.size",
  age: "board.space.sort.age",
};

function setSort(by: SpaceSort): void {
  sortBy = by;
  render(lastView);
}

function sortMenu(): MenuItem[] {
  return SPACE_SORTS.map((by) => ({ label: `${by === sortBy ? "✓ " : ""}${i18n.t(SORT_TEXT[by])}`, fn: () => setSort(by) }));
}

function tree(): boolean {
  return treeMode && sortBy === "name";
}

/**
 * Row indentation. Every row is a child of the root row (`~/.argo/space/`, `rootRow`), so it is indented one level,
 * in the flat list too (paths are counted from the root).
 */
function indentOf(depth: number): string {
  return `calc(16px + ${(tree() ? depth : 0) + 1} * 1.1em)`;
}
function indent(e: HTMLElement, depth: number): void {
  e.style.paddingLeft = indentOf(depth);
}

function rowButton(key: string, cls: string, onClick: () => void, menu: () => MenuItem[], dragPath: string | null): HTMLButtonElement {
  const r = make("button", cls);
  r.type = "button";
  r.tabIndex = -1;
  r.dataset.key = key;
  r.addEventListener("click", (e) => {
    // So that keys (Ctrl+V etc.) reach this tab: a row button may not take focus on click (WebKitGTK),
    // leaving it on the terminal that had it before.
    el("board-space")?.focus({ preventScroll: true });
    const toggle = isMac() ? e.metaKey : e.ctrlKey;
    if (toggle || e.shiftKey) {
      // Only add or extend the range (do not open or insert the path).
      picked = pickOnClick(picked, key, { toggle, range: e.shiftKey }, keysInOrder());
      select(key, false, true);
      return;
    }
    select(key, false);
    onClick();
  });
  r.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // On a selected item the selection is kept (as in file managers); with two or more, the menu is for all
    // of them.
    if (picked.keys.has(key) && picked.keys.size > 1) {
      select(key, false, true);
      showMenu(manyMenu(), e.clientX, e.clientY);
      return;
    }
    select(key, false);
    showMenu(menu(), e.clientX, e.clientY);
  });
  if (dragPath) dragOut(r, dragPath);
  return r;
}

// ─── Right-click menu, rename, delete, take out ──────────────────────────────────

type MenuItem = { label: string; fn: () => void };

function showMenu(items: MenuItem[], x: number, y: number): void {
  closePaneMenu();
  const menu = make("div", "pane-menu space-menu");
  for (const it of items) {
    const b = make("button", "pane-menu-item");
    b.appendChild(make("span", undefined, it.label));
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      closePaneMenu();
      it.fn();
    });
    menu.appendChild(b);
  }
  mountMenu(menu, x, y);
}

function spaceCall(cmd: string, args: Record<string, unknown>): void {
  void invoke(cmd, args).catch((e) => flash(el("board-space"), String(e)));
}

function copyPath(rel: string): void {
  void writeText(fullPath(rel)).then(
    () => flash(el("board-space"), i18n.t("board.space.copied")),
    (e) => flash(el("board-space"), String(e)),
  );
}

/** What is under a folder (`dir/`). */
function itemsUnder(dirKey: string): SpaceItem[] {
  const prefix = dirKey.toLowerCase();
  return (lastView?.items ?? []).filter((i) => i.path.toLowerCase().startsWith(prefix));
}

function lastPart(key: string): string {
  const parts = key.split("/").filter((p) => p !== "");
  return parts[parts.length - 1] ?? key;
}

/** So the name can be typed right away (opens that folder). The row appears once the listing arrives
 *  (`render` looks at `renaming`). */
function startNaming(rel: string, isDir: boolean): void {
  const parent = targetFolder(rel);
  if (parent) collapsed.delete(`${parent}/`);
  const key = isDir ? `${rel}/` : rel;
  selected = key;
  renaming = { key, draft: lastPart(key) };
  render(lastView);
}

function createFolder(parent: string): void {
  void invoke<string>("space_mkdir", { parent, name: i18n.t("board.space.new_folder_name") }).then(
    (rel) => {
      spaceLog("dir-created", { path: rel });
      startNaming(rel, true);
      void refreshSpaceDirs();
    },
    (e) => {
      spaceLog("failed", { action: "mkdir", parent, error: errorText(e) });
      flash(el("board-space"), i18n.t("board.space.create_failed", { error: String(e) }));
    },
  );
}

function createNote(parent: string): void {
  void invoke<string>("space_new_note", { parent, name: i18n.t("board.space.new_note_name") }).then(
    (rel) => {
      spaceLog("note-created", { path: rel });
      startNaming(rel, false);
      void requestSpaceSync(); // sync puts the file in the listing (the local listing is built even when not logged in)
      void refreshSpaceDirs(); // if created inside an empty folder, it is no longer empty
    },
    (e) => {
      spaceLog("failed", { action: "new-note", parent, error: errorText(e) });
      flash(el("board-space"), i18n.t("board.space.create_failed", { error: String(e) }));
    },
  );
}

function newItems(parent: string): MenuItem[] {
  return [
    { label: i18n.t("board.space.menu.new_folder"), fn: () => createFolder(parent) },
    { label: i18n.t("board.space.menu.new_note"), fn: () => createNote(parent) },
  ];
}

/** An empty folder (`dir/`) and the empty folders under it. Rust deletes them (refusing if anything is inside). */
function removeEmptyDirs(dirKey: string): void {
  const prefix = dirKey.toLowerCase();
  const under = (lastView?.dirs ?? []).filter((d) => `${d}/`.toLowerCase().startsWith(prefix));
  void Promise.all(under.map((d) => invoke("space_remove_dir", { path: d }).catch(() => undefined))).then(() => {
    if (under.length > 0) spaceLog("empty-dirs-removed", { paths: under });
    return refreshSpaceDirs();
  });
}

// ─── Copy, cut, paste, delete several ──────────────────────────────────

function itemAt(path: string): SpaceItem | undefined {
  return lastView?.items.find((i) => i.path === path);
}

/** Whether everything is on this computer (what was not downloaded cannot be carried). */
function allHere(key: string): boolean {
  return key.endsWith("/") ? itemsUnder(key).every((i) => i.here) : (itemAt(key)?.here ?? false);
}

/** Turn Rust's failure keys into words for people (unknown ones as they are). */
function moveError(e: unknown): string {
  const code = String(e);
  const known: Record<string, string> = {
    into_itself: "board.space.into_itself",
    not_here: "board.space.not_here",
    invalid_path: "board.space.rename_invalid",
  };
  return known[code] ? i18n.t(known[code]) : code;
}

/** Put files on the OS clipboard (pasteable in a file manager). Cancels a cut. */
function copyKeys(roots: string[]): void {
  const host = el("board-space");
  const here = roots.filter((k) => k.endsWith("/") || allHere(k));
  cut = new Set();
  render(lastView);
  if (here.length === 0) {
    flash(host, i18n.t("board.space.not_here"));
    return;
  }
  void writeFiles(here.map((k) => fullPath(keyPath(k)))).then(
    () => {
      spaceLog("clipboard-copied", { paths: here.map(keyPath) });
      flash(host, i18n.t("board.space.copied_n", { n: String(here.length) }));
    },
    (e) => {
      spaceLog("failed", { action: "clipboard-copy", paths: here.map(keyPath), error: errorText(e) });
      flash(host, String(e));
    },
  );
}

/** Cut (within the space only; nothing on the OS clipboard). Rows stay dimmed until pasted. */
function cutKeys(roots: string[]): void {
  if (!roots.every(allHere)) {
    flash(el("board-space"), i18n.t("board.space.not_here"));
    return;
  }
  cut = new Set(roots);
  spaceLog("cut", { paths: roots.map(keyPath) });
  render(lastView);
}

/** After moving or copying: open the target, sync and re-read empty folders. */
function afterPlacing(to: string): void {
  if (to) collapsed.delete(`${to}/`);
  void requestSpaceSync();
  void refreshSpaceDirs();
}

/** Move (`move`) or copy the (absolute) paths into `to`. Outside items are moved only when pasting something
 *  cut in a file manager. Returns the count placed. */
async function placeFrom(paths: string[], to: string, move: boolean): Promise<number> {
  const inside: string[] = [];
  const outside: string[] = [];
  for (const p of paths) {
    const rel = insideSpace(dir, p, isWindows());
    if (rel === null) outside.push(p);
    else inside.push(rel);
  }
  let n = 0;
  if (inside.length > 0) {
    const cmd = move ? "space_move" : "space_copy";
    const placed = await invoke<string[]>(cmd, { paths: inside, to }).catch((e) => {
      spaceLog("failed", { action: move ? "move" : "copy", paths: inside, to, error: errorText(e) });
      throw e;
    });
    spaceLog(move ? "moved" : "copied", { paths: inside, to, placed });
    n += placed.length;
  }
  if (outside.length > 0) {
    const cmd = move ? "space_move_in" : "space_copy_in";
    const placed = await invoke<string[]>(cmd, { paths: outside, to }).catch((e) => {
      spaceLog("failed", { action: move ? "move-in" : "copy-in", from: outside, to, error: errorText(e) });
      throw e;
    });
    spaceLog(move ? "moved-in" : "copied-in", { from: outside, to, placed: placed.length });
    n += placed.length;
  }
  afterPlacing(to);
  return n;
}

/** Paste: move cut items into `to` if any, else copy the files on the OS clipboard. */
async function pasteInto(to: string): Promise<void> {
  const host = el("board-space");
  try {
    if (cut.size > 0) {
      const paths = [...cut].map(keyPath);
      cut = new Set();
      const placed = await invoke<string[]>("space_move", { paths, to }).catch((e) => {
        spaceLog("failed", { action: "move", paths, to, via: "cut", error: errorText(e) });
        throw e;
      });
      spaceLog("moved", { paths, to, placed, via: "cut" });
      afterPlacing(to);
      render(lastView);
      return;
    }
    const files = await readFiles().catch(() => null);
    const paths = files?.paths ?? [];
    if (paths.length === 0) {
      flash(host, i18n.t("board.space.nothing_to_paste"));
      return;
    }
    // Items "cut" in a file manager are moved (the pasting side promises to move: GNOME / Windows). Then clear the
    // clipboard (pasting again would point at things that are gone).
    const wasCut = await invoke<boolean>("space_clipboard_is_cut").catch(() => false);
    spaceLog("pasted", { from: paths, to, cut: wasCut });
    const n = await placeFrom(paths, to, wasCut);
    if (wasCut) await clear().catch(() => undefined);
    flash(host, i18n.t("board.space.pasted", { n: String(n) }));
  } catch (e) {
    console.warn("[space] paste failed:", e);
    render(lastView);
    flash(host, moveError(e));
  }
}

/** Delete several (after confirming). Folders with nothing in them are deleted without asking. */
function deleteKeys(roots: string[]): void {
  const items = new Map<string, SpaceItem>();
  const dirs: string[] = [];
  for (const k of roots) {
    if (k.endsWith("/")) {
      dirs.push(k);
      for (const i of itemsUnder(k)) items.set(i.path, i);
    } else {
      const i = itemAt(k);
      if (i) items.set(i.path, i);
    }
  }
  if (items.size === 0) {
    for (const d of dirs) removeEmptyDirs(d);
    return;
  }
  const one = roots.length === 1;
  const text = !one
    ? i18n.t("board.space.delete_many", { n: String(items.size) })
    : roots[0].endsWith("/")
      ? i18n.t("board.space.delete_dir", { n: String(items.size) })
      : i18n.t("board.space.delete_file");
  confirming = { key: selected ?? roots[0], items: [...items.values()], text, dirs };
  render(lastView);
}

function clipItems(key: string): MenuItem[] {
  return [
    { label: i18n.t("board.space.menu.copy"), fn: () => copyKeys([key]) },
    { label: i18n.t("board.space.menu.cut"), fn: () => cutKeys([key]) },
  ];
}

function pasteItem(to: string): MenuItem {
  return { label: i18n.t("board.space.menu.paste"), fn: () => void pasteInto(to) };
}

/** Right-click with two or more selected. */
function manyMenu(): MenuItem[] {
  const roots = pickedRoots(picked.keys);
  return [
    { label: i18n.t("board.space.menu.copy"), fn: () => copyKeys(roots) },
    { label: i18n.t("board.space.menu.cut"), fn: () => cutKeys(roots) },
    { label: i18n.t("board.space.menu.delete_n", { n: String(roots.length) }), fn: () => deleteKeys(roots) },
  ];
}

/** Clipboard keys of the space tab (from `boardGit.ts`'s onKey). True if handled. */
export function handleSpaceShortcut(e: KeyboardEvent): boolean {
  const k = matchSpaceShortcut(e, isMac());
  if (!k) return false;
  const roots = pickedRoots(picked.keys.size > 0 ? picked.keys : selected ? [selected] : []);
  switch (k) {
    case "copy":
      if (roots.length === 0) return false;
      copyKeys(roots);
      return true;
    case "cut":
      if (roots.length === 0) return false;
      cutKeys(roots);
      return true;
    case "paste":
      void pasteInto(targetFolder(selected));
      return true;
    case "selectAll": {
      const host = el("board-space");
      picked = pickAll(keysInOrder());
      if (host) paintSelection(host, false);
      return true;
    }
    case "delete":
      if (roots.length === 0) return false;
      deleteKeys(roots);
      return true;
    case "clear":
      // Undo cut and multiple selection. With nothing to undo, Esc behaves as usual (back to the terminal).
      if (cut.size === 0 && picked.keys.size <= 1) return false;
      cut = new Set();
      picked = selected ? { keys: new Set([selected]), anchor: selected } : { keys: new Set(), anchor: null };
      render(lastView);
      return true;
  }
}

/** ⌘C / ⌘V / ⌘A are taken first by the window as terminal copy/paste (`shortcuts.ts`); yield while on the
 *  space tab. */
export function spaceTakesShortcut(e: KeyboardEvent): boolean {
  const host = el("board-space");
  if (!host || host.classList.contains("hidden") || !el("board")?.contains(document.activeElement)) return false;
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return false;
  return matchSpaceShortcut(e, isMac()) !== null;
}

function fileMenu(item: SpaceItem): MenuItem[] {
  const del: MenuItem = {
    label: i18n.t("board.space.menu.delete"),
    fn: () => deleteKeys([item.path]),
  };
  if (!item.here) return [{ label: i18n.t("board.space.fetch"), fn: () => void fetchSpaceItem(item.path) }, del];
  return [
    { label: i18n.t("board.space.menu.open"), fn: () => spaceCall("space_open", { path: item.path }) },
    { label: i18n.t("board.space.menu.reveal"), fn: () => spaceCall("space_reveal", { path: item.path }) },
    { label: i18n.t("board.space.insert_path"), fn: () => insertPath(item.path) },
    { label: i18n.t("board.space.menu.copy_path"), fn: () => copyPath(item.path) },
    ...clipItems(item.path),
    { label: i18n.t("board.space.menu.rename"), fn: () => startRename(item.path) },
    del,
  ];
}

function dirMenu(key: string): MenuItem[] {
  const inside = itemsUnder(key);
  const items: MenuItem[] = [
    { label: i18n.t("board.space.menu.open"), fn: () => spaceCall("space_open", { path: key }) },
    { label: i18n.t("board.space.menu.reveal"), fn: () => spaceCall("space_reveal", { path: key }) },
    { label: i18n.t("board.space.insert_path"), fn: () => insertPath(key) },
    { label: i18n.t("board.space.menu.copy_path"), fn: () => copyPath(key) },
    ...clipItems(key),
    pasteItem(key.slice(0, -1)),
  ];
  // If a folder holds something not downloaded, moving the folder would leave it behind: rename only when
  // everything is here.
  if (inside.every((i) => i.here)) items.push({ label: i18n.t("board.space.menu.rename"), fn: () => startRename(key) });
  items.push({
    label: i18n.t("board.space.menu.delete"),
    // A folder with nothing inside is deleted without asking (only on this computer, nothing to lose,
    // `deleteKeys`).
    fn: () => deleteKeys([key]),
  });
  return [...newItems(key.slice(0, -1)), ...items];
}

// "Delete" in the menu is not red; only the final [Delete] of the confirmation is.
// The confirmation does not name the item: the right-clicked row is visibly selected.
// `deleteKeys` shows the confirmation.

function confirmBox(): HTMLElement | null {
  if (!confirming) return null;
  const c = confirming;
  // One line right below the row being deleted (a box at the top would be far from the row and stretch vertically).
  const box = make("div", "space-confirm");
  box.appendChild(make("span", "space-confirm-text", c.text));
  const row = make("div", "space-confirm-actions");
  box.appendChild(row);
  row.append(
    button("board-guide-btn space-danger", i18n.t("board.space.delete_yes"), "", () => {
      confirming = null;
      render(lastView);
      void deleteSpaceItems(c.items).then((kept) => {
        if (kept > 0) flash(el("board-space"), i18n.t("board.space.delete_kept", { n: String(kept) }));
        // After deleting a folder, also the empty folders left inside (deleting files leaves empty child folders).
        for (const d of c.dirs) removeEmptyDirs(d);
      });
    }),
    button("board-guide-btn", i18n.t("board.space.cancel"), "", () => {
      confirming = null;
      render(lastView);
    }),
  );
  return box;
}

function startRename(key: string): void {
  renaming = { key, draft: lastPart(key) };
  render(lastView);
}

function commitRename(): void {
  if (!renaming) return;
  const { key, draft } = renaming;
  const isDir = key.endsWith("/");
  const name = draft.trim();
  if (name === lastPart(key)) {
    renaming = null;
    render(lastView);
    return;
  }
  if (!validSpaceName(name)) {
    flash(el("board-space"), i18n.t("board.space.rename_invalid"));
    return;
  }
  const base = key.replace(/\/$/, "");
  const parent = base.includes("/") ? base.slice(0, base.lastIndexOf("/") + 1) : "";
  const to = parent + name;
  const item = isDir ? null : lastView?.items.find((i) => i.path === key);
  const call = isDir
    ? invoke("space_rename_dir", { from: base, to })
    : invoke("space_rename", { from: key, to, expected: item?.sha256 ?? "" });
  void call.then(
    () => {
      spaceLog("renamed", { from: isDir ? base : key, to, dir: isDir });
      renaming = null;
      selected = isDir ? `${to}/` : to;
      void requestSpaceSync();
      if (isDir) void refreshSpaceDirs(); // empty folders are not synced
      render(lastView);
    },
    (e) => {
      const reason = String(e);
      spaceLog("failed", { action: "rename", from: isDir ? base : key, to, dir: isDir, error: reason });
      flash(
        el("board-space"),
        reason === "exists" || reason === "changed_locally"
          ? i18n.t("board.space.rename_exists")
          : reason === "invalid_path"
            ? i18n.t("board.space.rename_invalid")
            : i18n.t("board.space.rename_failed", { error: reason }),
      );
    },
  );
}

/** The row being renamed (a button cannot contain an input, so the whole row is replaced). */
function renameRow(depth: number, icon: HTMLElement): HTMLElement {
  const row = make("div", "git-row space-row space-renaming");
  indent(row, depth);
  if (tree()) row.appendChild(make("span", "git-chevron"));
  row.appendChild(icon);
  const input = make("input", "space-rename-input");
  input.type = "text";
  input.spellcheck = false;
  input.value = renaming?.draft ?? "";
  input.addEventListener("input", () => {
    if (renaming) renaming.draft = input.value;
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      commitRename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      renaming = null;
      render(lastView);
    }
  });
  // Clicking outside cancels (only Enter commits, so nothing is changed by accident).
  // Watch for "pressed outside", not blur: a new folder's field appears right after creation (before the button is
  // released), so releasing moves focus away and blur would remove the field before the name is typed.
  const away = (e: PointerEvent) => {
    if (!row.isConnected) {
      window.removeEventListener("pointerdown", away, true); // the old field was replaced by a redraw
      return;
    }
    if (row.contains(e.target as Node)) return;
    window.removeEventListener("pointerdown", away, true);
    if (renaming) {
      renaming = null;
      render(lastView);
    }
  };
  window.addEventListener("pointerdown", away, true);
  // If focus left without a press (button release, redraw), put it back in the field.
  input.addEventListener("blur", () => {
    setTimeout(() => {
      // Do not take it back if it went to the terminal etc. (board closed by key); only if it is inside the
      // board or nowhere.
      const now = document.activeElement;
      const drifted = now === null || now === document.body || !!el("board")?.contains(now);
      if (renaming && row.isConnected && now !== input && drifted) input.focus();
    }, 0);
  });
  row.appendChild(input);
  requestAnimationFrame(() => {
    input.focus();
    // Select up to the extension only the first time (a redraw during sync keeps the draft, cursor at the end).
    if (renaming && !renaming.placed) {
      renaming.placed = true;
      const dot = input.value.lastIndexOf(".");
      input.setSelectionRange(0, dot > 0 && !renaming.key.endsWith("/") ? dot : input.value.length);
    }
  });
  return row;
}

/** Dragging a row a little takes the item out of the window (desktop, file manager, other apps). */
function dragOut(row: HTMLElement, rel: string): void {
  row.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const move = (m: MouseEvent) => {
      if (Math.abs(m.clientX - x0) + Math.abs(m.clientY - y0) < 6) return;
      stop();
      // Dragging one of the selected items takes all of them (only those on this computer).
      const keys = picked.keys.has(rel) && picked.keys.size > 1 ? pickedRoots(picked.keys).filter(allHere) : [rel];
      void startDrag({ item: keys.map((k) => fullPath(k)), icon: "" }).catch((err) => console.warn("[space] drag", err));
    };
    const stop = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", stop);
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", stop);
  });
}

/** Home, to shorten to `~`. Asked once on first draw and redrawn when it arrives (full path if unavailable). */
let home: string | undefined;
let homeAsked = false;
function askHomeOnce(): void {
  if (homeAsked) return;
  homeAsked = true;
  void homeDir()
    .then((h) => {
      home = h;
      render(lastView);
    })
    .catch(() => {});
}

/**
 * The top root row: the space's local location (`~/.argo/space/`). Press to open the folder, right-click to
 * copy the path. Not part of the selectable rows (j / k, cut, paste): it is a header-like row.
 */
function rootRow(spaceDir: string): HTMLElement {
  askHomeOnce();
  const b = document.createElement("button");
  b.className = "git-row git-dir space-row space-root";
  b.title = spaceDir;
  b.append(make("span", "file-icon is-folder", folderIcon(true)), make("span", "git-path", spaceRootLabel(spaceDir, home, isWindows())));
  b.appendChild(button("board-btn space-insert-path", "⇥", i18n.t("board.space.insert_path"), () => insertPath("")));
  b.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".space-insert-path")) return;
    spaceCall("space_open", { path: "" });
  });
  b.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    showMenu(
      [
        { label: i18n.t("board.space.menu.open"), fn: () => spaceCall("space_open", { path: "" }) },
        { label: i18n.t("board.space.menu.copy_path"), fn: () => copyPath("") },
      ],
      e.clientX,
      e.clientY,
    );
  });
  return b;
}

/** Looks like the buttons of the settings window (`.setting-action-btn`). */
function signInFoot(): HTMLElement {
  const foot = make("div", "space-sign-in-foot");
  foot.appendChild(button("setting-action-btn compact space-sign-in", i18n.t("board.space.sign_in"), "", () => openSettings("account")));
  return foot;
}

function dirRow(r: TreeDirRow): HTMLElement {
  if (renaming?.key === r.key) return renameRow(r.depth, make("span", "file-icon is-folder", folderIcon(r.open)));
  const allHere = itemsUnder(r.key).every((i) => i.here);
  const b = rowButton(
    r.key,
    "git-row git-dir space-row",
    () => {
      if (collapsed.has(r.key)) collapsed.delete(r.key);
      else collapsed.add(r.key);
      render(lastView);
    },
    () => dirMenu(r.key),
    allHere ? r.key : null,
  );
  indent(b, r.depth);
  b.title = r.key;
  b.append(
    make("span", "git-chevron", chevron(r.open)),
    make("span", "file-icon is-folder", folderIcon(r.open)),
    make("span", "git-path", r.name),
  );
  // ⇥ goes before the count (invisible until hover but takes width: after it, the size column would misalign
  // with file rows).
  b.appendChild(button("board-btn space-insert-path", "⇥", i18n.t("board.space.insert_path"), () => insertPath(r.key)));
  if (r.count > 0) {
    b.appendChild(make("span", "git-count", String(r.count)));
    b.appendChild(make("span", "git-stat space-size", humanSize(dirSizes.get(r.key) ?? 0)));
  }
  else {
    // Empty folder: only on this computer (put something in to have it show up elsewhere).
    const only = make("span", "git-count space-local-dir", i18n.t("board.space.local_dir"));
    only.title = i18n.t("board.space.local_dir_hint");
    b.appendChild(only);
  }
  return b;
}

function fileRow(r: TreeFileRow<SpaceItem>): HTMLElement[] {
  const item = r.file;
  if (renaming?.key === r.key) return [renameRow(r.depth, make("span", "file-icon", fileIcon(item.path)))];
  const b = rowButton(
    r.key,
    "git-row space-row",
    () => {
      if (!item.here) void fetchSpaceItem(item.path);
      else insertPath(item.path); // notes too
    },
    () => fileMenu(item),
    item.here ? item.path : null,
  );
  indent(b, r.depth);
  b.title = `${item.path} — ${i18n.t("board.space.insert_path")}`;
  if (tree()) b.appendChild(make("span", "git-chevron")); // align the marker column with folders at the same depth
  b.appendChild(make("span", "file-icon", fileIcon(item.path)));
  b.appendChild(make("span", "git-path", r.name));
  // "Not sent" only when logged in (otherwise it applies to everything and means nothing; the header says it once).
  if (item.localOnly && lastView?.status !== "signed_out") b.appendChild(make("span", "space-badge", i18n.t("board.space.local_only")));
  if (sortBy === "age") {
    const when = make("span", "git-stat space-age", ago(item.updatedAt));
    when.title = new Date(item.updatedAt).toLocaleString(i18n.getActiveLanguage());
    b.appendChild(when);
  }
  b.appendChild(make("span", "git-stat space-size", humanSize(item.size)));
  if (!item.here) {
    b.appendChild(button("board-btn space-fetch file-icon", CLOUD_DOWNLOAD, i18n.t("board.space.fetch"), () => void fetchSpaceItem(item.path)));
    b.classList.add("space-absent");
  }
  return [b];
}

let lastView: SpaceView | null = null;

function render(v: SpaceView | null): void {
  const host = el("board-space");
  if (!host || !v) return;
  dir = v.dir;
  const bar = make("div", "git-bar");
  const title = make("span", "git-bar-title", statusLine(v));
  bar.appendChild(title);
  // The fill bar sits on the same line, right of the usage text (takes the leftover width; shorter with more
  // buttons).
  const m = meter(v);
  if (m) {
    bar.classList.add("has-meter");
    bar.appendChild(m);
  }
  if (v.items.length > 0) {
    bar.appendChild(
      button("board-btn space-sort", `${i18n.t(SORT_TEXT[sortBy])} ▾`, i18n.t("board.space.sort_hint"), (e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        showMenu(sortMenu(), r.left, r.bottom);
      }),
    );
  }
  if (v.items.length > 0 && sortBy === "name") {
    bar.appendChild(
      button("board-btn git-tree-toggle", i18n.t(treeMode ? "board.git.flat" : "board.git.tree"), i18n.t("board.git.tree_hint"), () => toggleTree()),
    );
  }
  // + new folder / note (target is the selection, `targetFolder`). Visible before discovering right-click.
  bar.appendChild(
    button("board-btn space-new", "+", i18n.t("board.space.new"), (e) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      showMenu(newItems(targetFolder(selected)), r.left, r.bottom);
    }),
  );
  // Opening goes through Rust's command (only inside the space), not the opener plugin's JS API, which lacks
  // permission.
  if (v.dir) bar.appendChild(button("board-btn file-icon", folderIcon(true), i18n.t("board.space.open_folder"), () => spaceCall("space_open", { path: "" })));
  bar.appendChild(button("board-btn", "↻", i18n.t("board.git.reload"), () => void requestSpaceSync()));
  const parts: HTMLElement[] = [bar];
  if (v.dir) parts.push(rootRow(v.dir)); // paths in the list are relative to this (shown when empty too: what is put here gets carried)
  if (v.items.length === 0 && v.dirs.length === 0) {
    const empty = make("div", "git-note space-empty");
    empty.appendChild(make("div", undefined, i18n.t("board.space.empty")));
    empty.appendChild(make("code", undefined, "argotty-space put <file>"));
    parts.push(empty);
  }
  dirSizes = folderSizes(v.items);
  rows = tree() ? treeRows(v.items, collapsed, v.dirs) : flatRows(sortSpaceItems(v.items, sortBy));
  // The app settings folder (`argotty/`: profiles and color schemes) starts closed, since people mostly want
  // their own files. Closed once; once opened it stays open for this run.
  const appDir = tree() ? rows.find((r) => r.kind === "dir" && r.depth === 0 && r.key.startsWith(APP_DIR) && !defaulted.has(r.key)) : undefined;
  if (appDir) {
    defaulted.add(appDir.key);
    collapsed.add(appDir.key);
    rows = treeRows(v.items, collapsed, v.dirs);
  }
  const ask = confirmBox();
  for (const r of rows) {
    if (r.kind === "dir") parts.push(dirRow(r));
    else parts.push(...fileRow(r));
    if (ask && r.key === confirming?.key) {
      ask.style.marginLeft = indentOf(r.depth);
      parts.push(ask);
    }
  }
  if (ask && !ask.isConnected && !parts.includes(ask)) confirming = null; // the row is gone (after a sync)
  if (v.skipped.length > 0) {
    parts.push(make("div", "git-note", i18n.t("board.space.skipped")));
    for (const s of v.skipped) {
      const r = make("div", "git-row static space-skipped");
      r.appendChild(make("span", "git-path", s.path));
      r.appendChild(make("span", "git-stat", SKIP_TEXT[s.reason] ? i18n.t(SKIP_TEXT[s.reason]) : s.reason));
      parts.push(r);
    }
  }
  // When not logged in, "Log in" at the bottom right of the tab (opens Settings → Account).
  host.classList.toggle("is-signed-out", v.status === "signed_out");
  if (v.status === "signed_out") parts.push(signInFoot());
  const top = host.scrollTop;
  // A redraw removes the focused row and focus falls to body (keys would stop reaching the board): return it
  // to the tab.
  const hadFocus = host.contains(document.activeElement);
  host.replaceChildren(...parts);
  host.scrollTop = top;
  if (hadFocus && !host.contains(document.activeElement)) host.focus({ preventScroll: true });
  paintSelection(host, false);
}

function toggleTree(): void {
  // Largest and oldest are flat lists: ` / t switches back to name order first.
  if (sortBy !== "name") sortBy = "name";
  else treeMode = !treeMode;
  render(lastView);
}

// ─── Selection and keys (from `boardGit.ts`'s onKey, while the space tab is shown) ──────────────────────────

function selectable(host: HTMLElement): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>("[data-key]")];
}

/** Draw the selection. If the key is gone, go to the row at the last position. */
function paintSelection(host: HTMLElement, reveal: boolean): void {
  const items = selectable(host);
  let i = selected === null ? -1 : items.findIndex((x) => x.dataset.key === selected);
  if (i < 0 && selected !== null && items.length > 0) i = Math.min(selectedIndex, items.length - 1);
  selected = i >= 0 ? (items[i].dataset.key ?? null) : null;
  if (i >= 0) selectedIndex = i;
  // The whole selection: drop vanished rows; if the cursor moved out (by keys or rename), keep only the cursor.
  const present = new Set(items.map((x) => x.dataset.key ?? ""));
  for (const k of [...picked.keys]) if (!present.has(k)) picked.keys.delete(k);
  if (selected === null) picked = { keys: new Set(), anchor: null };
  else if (!picked.keys.has(selected)) picked = { keys: new Set([selected]), anchor: selected };
  items.forEach((x, j) => {
    const k = x.dataset.key ?? "";
    x.classList.toggle("selected", j === i || picked.keys.has(k));
    x.classList.toggle("space-cut", isCut(k));
  });
  if (reveal && i >= 0) items[i].scrollIntoView({ block: "nearest" });
}

/** The cut item or something under it. */
function isCut(key: string): boolean {
  if (cut.size === 0) return false;
  const k = key.split(SUB)[0].toLowerCase();
  for (const c of cut) {
    const lc = c.toLowerCase();
    if (k === lc || (lc.endsWith("/") && k.startsWith(lc))) return true;
  }
  return false;
}

/**
 * Clear the selection (otherwise the selection color of a folder picked in the tree stays). True if cleared
 * (false if nothing was selected). Used on clicks where there is no row, and the first Esc (the second goes
 * to the terminal, `boardGit.ts`).
 */
export function clearSpaceSelection(): boolean {
  const host = el("board-space");
  if (!host || (selected === null && picked.keys.size === 0)) return false;
  selected = null;
  picked = { keys: new Set(), anchor: null };
  paintSelection(host, false);
  return true;
}

/** Move the cursor to `key`. Unless `keep`, the selection becomes just that one (plain click or key movement). */
function select(key: string | null, reveal = true, keep = false): void {
  const host = el("board-space");
  if (!host || key === null) return;
  selected = key;
  if (!keep) picked = { keys: new Set([key]), anchor: key };
  paintSelection(host, reveal);
}

function keysInOrder(): string[] {
  const host = el("board-space");
  return host ? selectable(host).map((x) => x.dataset.key ?? "") : [];
}

/** `h` / left arrow: close an open folder, otherwise go to the parent folder. */
function back(): void {
  if (selected === null) return;
  const row = rows.find((r) => r.key === selected);
  if (row?.kind === "dir" && row.open) {
    collapsed.add(row.key);
    render(lastView);
    return;
  }
  select(parentDirKey(selected, rows));
}

/** Board keys (`boardKeys.ts`). True if it moved. */
export function handleSpaceKey(key: BoardKey): boolean {
  const host = el("board-space");
  if (!host) return false;
  const keys = () => selectable(host).map((x) => x.dataset.key ?? "");
  switch (key) {
    case "down": case "up": case "first": case "last":
      select(moveSelection(keys(), selected, key));
      return true;
    case "halfDown": case "halfUp": {
      const items = selectable(host);
      const step = Math.max(1, Math.floor(host.clientHeight / 2 / Math.max(1, items[0]?.offsetHeight ?? 20)));
      let k = selected;
      for (let n = 0; n < step; n++) k = moveSelection(keys(), k, key === "halfDown" ? "down" : "up");
      select(k);
      return true;
    }
    case "open": {
      const item = selectable(host).find((x) => x.dataset.key === selected);
      item?.click();
      return true;
    }
    case "back":
      back();
      return true;
    case "toggleTree":
      toggleTree();
      return true;
    case "reload":
      void requestSpaceSync();
      return true;
  }
  return false;
}

/** Whether a drop point (CSS pixels) is over the space tab (its content or tab button). */
export function isOverSpace(x: number, y: number): boolean {
  const hit = document.elementFromPoint(x, y);
  return !!hit?.closest('#board-space:not(.hidden), .board-tab[data-view="space"]');
}

/** Target folder of a drop (`""` is the top): inside a folder row; a file row's folder; otherwise the top. */
function dropFolder(x: number, y: number): string {
  const row = document.elementFromPoint(x, y)?.closest<HTMLElement>("#board-space [data-key]");
  return row ? targetFolder(row.dataset.key ?? null) : "";
}

let dropRow: Element | null = null;

/** Mark what can receive a drop (the whole tab) and the target folder row. Coordinates in CSS pixels. */
export function markSpaceDrop(on: boolean, at?: { x: number; y: number }): void {
  const to = on && at ? dropFolder(at.x, at.y) : "";
  // Do not paint the whole tab: mark only the folder row that will receive it, and draw a thin outline only when it
  // goes to the top.
  el("board-space")?.classList.toggle("space-drop-target", on && to === "");
  document.querySelector('.board-tab[data-view="space"]')?.classList.toggle("space-drop-target", on);
  const row = to ? document.querySelector(`#board-space [data-key="${CSS.escape(`${to}/`)}"]`) : null;
  if (row === dropRow) return;
  dropRow?.classList.remove("space-drop-row");
  row?.classList.add("space-drop-row");
  dropRow = row;
}

/** Put a dropped item into the folder where it landed: items from outside are copied, dragged space rows are
 *  moved. CSS pixels. */
export async function dropOnSpace(paths: string[], at?: { x: number; y: number }): Promise<void> {
  const host = el("board-space");
  const to = at ? dropFolder(at.x, at.y) : "";
  const outside = paths.filter((p) => insideSpace(dir, p, isWindows()) === null);
  const inside = paths.filter((p) => insideSpace(dir, p, isWindows()) !== null);
  spaceLog("dropped", { from: paths, to });
  try {
    if (inside.length > 0) {
      // Dropping a folder onto itself (dragging and giving up) does nothing.
      await placeFrom(inside, to, true).catch((e) => {
        if (String(e) !== "into_itself") throw e;
      });
    }
    if (outside.length > 0) {
      const n = await placeFrom(outside, to, false);
      flash(host, i18n.t("board.space.dropped", { n: String(n) }));
    }
  } catch (e) {
    flash(host, moveError(e));
  }
}

function flash(host: HTMLElement | null, text: string): void {
  if (!host) return;
  const n = make("div", "git-note space-flash", text);
  host.prepend(n);
  setTimeout(() => n.remove(), 4000);
}

export function initBoardSpace(): void {
  // Pressing where there is no row (e.g. margin below the list) clears the selection.
  el("board-space")?.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-key], button, input, .space-sign-in-foot, .board-menu")) return;
    clearSpaceSelection();
  });
  // Right-click where there is no row: new folder / note at the top (a row's right-click is the row menu and
  // stops there).
  el("board-space")?.addEventListener("contextmenu", (e) => {
    if (e.target instanceof HTMLInputElement) return; // the name field keeps the usual right-click (paste)
    e.preventDefault();
    showMenu([...newItems(""), pasteItem("")], e.clientX, e.clientY);
  });
  onSpaceView((v) => {
    lastView = v;
    render(v);
  });
}
