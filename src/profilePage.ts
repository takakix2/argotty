// profilePage.ts: the Settings -> "Profile" page (`src-tauri/src/profiles.rs`).
//
// A profile is a bundle of appearance settings (`~/.argo/profiles/<name>.toml`). While one is selected,
// appearance changes made in settings are written to it (Rust copies them on each save). "Default" means no
// profile.
//
// The page has two parts: the list (click to select, the selected one is marked; at the right, the pencil renames
// in place and × deletes) and a field to save the current appearance under a name. Deleting removes the file and
// cannot be undone, so a confirmation dialog (`#profile-delete-confirm`) comes first. Deleting the selected one
// returns to "Default" and keeps the appearance (`delete_profile`). "Default" has neither button (there is no
// file). Selecting and creating are Rust commands; the returned settings are applied to this window (Rust
// forwards them to the other windows).

import { invoke } from "@tauri-apps/api/core";
import { adoptConfig, onConfigFromOtherWindow } from "./configBus";
import { currentSettings } from "./themes";
import { i18n } from "./i18n";
import { initAccountPanel } from "./accountPanel";
import { requestSync } from "./cloudSync";

type Settings = typeof currentSettings;
/** `ProfileError` in `profiles.rs`. */
type ProfileError = "invalid_name" | "exists" | "not_found" | "unreadable" | "io";

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

function errorText(e: unknown): string {
  switch (e as ProfileError) {
    case "invalid_name":
      return i18n.t("settings.profile.error_name");
    case "exists":
      return i18n.t("settings.profile.error_exists");
    case "not_found":
      return i18n.t("settings.profile.error_missing");
    case "unreadable":
      return i18n.t("settings.profile.error_unreadable");
    default:
      return i18n.t("settings.profile.error_io");
  }
}

function note(text: string): void {
  const row = el("profile-note");
  if (!row) return;
  row.textContent = text;
  row.classList.toggle("hidden", text === "");
}

/** Name of the selected one as shown in the list ("Default" is empty). Used to notice another window
 *  reselecting. */
let shownActive: string | null = null;

/** Name about to be deleted with ×. Only while the confirmation dialog is open. */
let pendingDelete: string | null = null;

function askDelete(name: string): void {
  const dialog = el<HTMLDialogElement>("profile-delete-confirm");
  const text = el("profile-delete-text");
  if (!dialog || !text) return; // never delete where there is nothing to confirm with (it always exists)
  pendingDelete = name;
  text.textContent = i18n.t("settings.profile.delete_question", { name });
  dialog.showModal();
}

const PENCIL =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

/** The profile being renamed. While set, the list is not rebuilt (it would drop the half-typed name). */
let renaming: string | null = null;

/** Replaces the row with a name field. Enter or leaving the field renames, Esc cancels.
 *  A name refused on Enter stays in the field; on leaving, the old name comes back (the reason shows either
 *  way). */
function startRename(row: HTMLElement, name: string): void {
  if (renaming !== null) return;
  renaming = name;
  const input = document.createElement("input");
  input.className = "setting-text-input profile-rename";
  input.maxLength = 64;
  input.spellcheck = false;
  input.autocomplete = "off";
  input.value = name;
  input.setAttribute("aria-label", i18n.t("settings.profile.name"));
  const finish = (): void => {
    renaming = null;
    void refresh();
  };
  let busy = false;
  const commit = async (leaving: boolean): Promise<void> => {
    if (busy || renaming === null) return;
    const to = input.value.trim();
    if (to === "" || to === name) {
      note("");
      return finish();
    }
    busy = true;
    const done = await run("rename_profile", name, { to });
    busy = false;
    if (done || leaving) finish();
    else input.focus();
  };
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // Enter that commits an IME composition is not committing the name
    if (e.key === "Enter") void commit(false);
    if (e.key === "Escape") {
      e.stopPropagation();
      note("");
      finish();
    }
  });
  input.addEventListener("blur", () => void commit(true));
  row.replaceChildren(input);
  input.focus();
  input.select();
}

function rowButton(content: string, label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "profile-action";
  b.innerHTML = content;
  b.setAttribute("aria-label", label);
  b.title = label;
  b.addEventListener("click", onClick);
  return b;
}

/** A row = select button + (except "Default") rename and delete buttons. Buttons cannot nest, so they sit
 *  side by side. */
function item(name: string, active: boolean): HTMLElement {
  const row = document.createElement("div");
  row.className = "profile-row";
  row.append(selectButton(name, active));
  if (name !== "") {
    row.append(
      rowButton(PENCIL, i18n.t("settings.profile.rename", { name }), () => startRename(row, name)),
      rowButton("×", i18n.t("settings.profile.delete", { name }), () => askDelete(name)),
    );
  }
  return row;
}

function selectButton(name: string, active: boolean): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "profile-item";
  b.classList.toggle("active", active);
  b.setAttribute("role", "radio");
  b.setAttribute("aria-checked", String(active));
  const label = document.createElement("span");
  label.className = "profile-item-name";
  if (name === "") {
    label.dataset.i18n = "settings.profile.default"; // re-translated when the language changes
    label.textContent = i18n.t("settings.profile.default");
  } else {
    label.textContent = name;
  }
  const mark = document.createElement("span");
  mark.className = "profile-item-mark";
  mark.textContent = active ? "✓" : "";
  b.append(mark, label); // ✓ on the left; unmarked rows leave the same width so names line up
  b.addEventListener("click", () => {
    if (!b.classList.contains("active")) void run("switch_profile", name);
  });
  return b;
}

/** Rebuild the list from the files on disk (called from outside: the settings window watcher, when a profile
 *  arrives). */
export function refreshProfiles(): void {
  void refresh();
}

async function refresh(): Promise<void> {
  const list = el("profile-list");
  if (!list) return;
  let names: string[] = [];
  try {
    names = await invoke<string[]>("list_profiles");
  } catch (e) {
    console.warn("[profiles] list failed:", e);
  }
  if (renaming !== null) return;
  const active = names.includes(currentSettings.profile) ? currentSettings.profile : "";
  shownActive = currentSettings.profile;
  list.replaceChildren(item("", active === ""), ...names.map((n) => item(n, n === active)));
}

/** Runs a command and applies the returned settings to this window. Failures show under the list. */
async function run(command: string, name: string, more: Record<string, string> = {}): Promise<boolean> {
  try {
    adoptConfig(await invoke<Settings>(command, { name, ...more }));
    note("");
    // Created, renamed, deleted or reselected: sync it if logged in (otherwise nothing happens, `cloudSync.ts`).
    void requestSync().then(() => refresh());
    return true;
  } catch (e) {
    note(errorText(e));
    return false;
  } finally {
    await refresh();
  }
}

/** Once, when the settings screen is built. */
export function initProfilePage(): void {
  const input = el<HTMLInputElement>("setting-profile-name");
  if (!el("profile-list") || !input) return;

  const placeholder = (): void => {
    input.placeholder = i18n.t("settings.profile.name");
    input.setAttribute("aria-label", input.placeholder);
  };
  placeholder();
  input.addEventListener("focus", placeholder); // also right after a language change

  const save = async (): Promise<void> => {
    const name = input.value.trim();
    if (name === "") {
      input.focus();
      return;
    }
    if (await run("save_profile_as", name)) input.value = "";
  };
  el("btn-profile-save")?.addEventListener("click", () => void save());

  // Confirmation before deleting. Esc and clicking outside the dialog cancel (same as the plugin dialog).
  const dialog = el<HTMLDialogElement>("profile-delete-confirm");
  dialog?.addEventListener("close", () => {
    pendingDelete = null;
  });
  dialog?.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  el("btn-profile-delete-cancel")?.addEventListener("click", () => dialog?.close());
  el("btn-profile-delete-confirm")?.addEventListener("click", () => {
    const name = pendingDelete;
    dialog?.close();
    if (name !== null) void run("delete_profile", name);
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return; // Enter that commits an IME composition is not committing the name
    if (e.key === "Enter") void save();
  });

  // Rebuild only when another window reselected (settings arrive many times while a slider is dragged).
  onConfigFromOtherWindow(() => {
    if (currentSettings.profile !== shownActive) void refresh();
  });
  void refresh();

  // Account and sync: rebuild when sync changed the list.
  initAccountPanel(() => void refresh());
}
