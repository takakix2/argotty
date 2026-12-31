// memoryPanel.ts — Settings → Account: keeping Claude Code's memory in step between computers.
//
// The work is in Rust (`memory.rs`), which syncs while the app runs. This shows one status line and the
// dialog that adds projects. Nothing is shown on a computer without Claude Code.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { i18n } from "./i18n";

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

type Status = { files: number; last_sync: number; conflicts: number };
type Overview = { status: Status | null; paused: string | null; health: { state: string; message: string } };
type Project = { id: string; name: string; notes: number; state: "separate" | "linked" | "elsewhere" };
type Projects = { folder: string; projects: Project[] };
type Added = { needs_phrase: boolean; made: string | null };

/** What the library or its server answered → what to say. Unknown answers are shown as they came. */
function explain(error: unknown): string {
  const text = String(error);
  const has = (code: string): boolean => text.includes(code);
  if (has("INVALID_LOGIN_CREDENTIALS") || has("INVALID_PASSWORD")) return i18n.t("settings.memory.wrong_password");
  if (has("WRONG_PHRASE")) return i18n.t("settings.memory.wrong_phrase");
  if (has("not_allowed")) return i18n.t("settings.memory.not_open");
  if (has("20 MB for synced files")) return i18n.t("settings.memory.full");
  const large = /^(.*): larger than 1 MB/.exec(text)?.[1];
  if (large !== undefined) return i18n.t("settings.memory.too_large", { name: large });
  if (has("already keeping")) return i18n.t("settings.memory.busy");
  return i18n.t("settings.memory.failed", { error: text });
}

/** What to say while a log-out has stopped it: only the account it was stopped for goes on. */
export function pausedText(paused: string, account: string | null, health: Overview["health"]): string {
  if (account?.toLowerCase() !== paused.toLowerCase()) return i18n.t("settings.memory.paused_other");
  if (health.state === "syncing") return i18n.t("settings.memory.syncing");
  if (health.state === "problem" && !health.message.includes("CANNOT_RESUME")) return explain(health.message);
  return i18n.t("settings.memory.paused");
}

let accountEmail: () => Promise<string | null> = async () => null;
let drawing = 0;

/** Reads the status again and draws the rows. */
export async function draw(): Promise<void> {
  const rows = el("account-memory");
  const line = el("memory-status");
  if (!rows || !line) return;
  const turn = ++drawing;
  const [overview, found, account] = await Promise.all([invoke<Overview>("memory_overview"), invoke<Projects>("memory_projects"), accountEmail()]);
  if (turn !== drawing) return; // a newer read is on its way
  const { status, paused, health } = overview;
  rows.classList.toggle("hidden", !status && found.projects.length === 0);
  el("btn-memory-stop")?.classList.toggle("hidden", !status);
  el("btn-memory-phrase")?.classList.toggle("hidden", !status);
  const add = el("btn-memory-add");
  if (add) add.textContent = status ? i18n.t("settings.memory.add_projects") : i18n.t("settings.memory.add");

  let text = "";
  if (status) {
    if (health.state === "problem") text = explain(health.message);
    else if (health.state === "syncing") text = i18n.t("settings.memory.syncing");
    else if (status.last_sync === 0) text = i18n.t("settings.memory.waiting");
    else {
      const time = new Date(status.last_sync * 1000).toLocaleString(i18n.getActiveLanguage(), { dateStyle: "short", timeStyle: "short" });
      text = i18n.t("settings.memory.synced", { time, files: String(status.files) });
    }
    if (status.conflicts > 0) text += `\n${i18n.t("settings.memory.conflicts", { count: String(status.conflicts) })}`;
  } else if (paused !== null) text = pausedText(paused, account, health);
  line.textContent = text;
  line.classList.toggle("error", health.state === "problem");
}

function projectRow(project: Project): HTMLLabelElement {
  const row = document.createElement("label");
  row.className = "memory-project";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.value = project.id;
  // One that already shares the folder cannot be taken out here; a link of the person's own is left alone.
  box.checked = project.state === "linked";
  box.disabled = project.state !== "separate";
  const name = document.createElement("span");
  // The library names the home directory itself in Japanese.
  name.textContent = project.name === "ホームフォルダ" ? i18n.t("settings.memory.home") : project.name;
  const notes = document.createElement("span");
  notes.className = "memory-project-notes";
  notes.textContent = project.state === "linked" ? i18n.t("settings.memory.linked") : i18n.t("settings.memory.notes", { count: String(project.notes) });
  row.append(box, name, notes);
  return row;
}

/** Preselected are the projects already linked, or on a computer with none the one with the most notes. */
function projectRows(projects: Project[]): HTMLElement[] {
  // One with a link of the person's own cannot be chosen.
  const choosable = projects.filter((p) => p.state !== "elsewhere");
  const linked = choosable.filter((p) => p.state === "linked");
  const chosen = linked.length > 0 ? linked : choosable.slice(0, 1); // they come sorted by notes
  return choosable.map((p) => {
    const row = projectRow(p);
    if (chosen.includes(p)) row.querySelector("input")!.checked = true;
    return row;
  });
}

/** The chosen projects in a few words. */
export function chosenText(names: string[]): string {
  const [name, ...rest] = [...names].sort((a, b) => a.length - b.length); // the shortest name is the most general place
  if (name === undefined) return i18n.t("settings.memory.none");
  return rest.length === 0 ? name : i18n.t("settings.memory.chosen_more", { name, count: String(rest.length) });
}

/** Once, when the settings screen is built. `email` is the signed-in account's. */
export function initMemoryPanel(email: () => Promise<string | null>): void {
  accountEmail = email;
  const dialog = el<HTMLDialogElement>("memory-dialog");
  const list = el("memory-pick");
  const password = el<HTMLInputElement>("memory-password");
  const phrase = el<HTMLInputElement>("memory-phrase-input");
  const error = el("memory-error");
  const confirm = el<HTMLButtonElement>("btn-memory-confirm");
  const cancel = el<HTMLButtonElement>("btn-memory-cancel");
  const picked = el<HTMLButtonElement>("btn-memory-picked");
  if (!dialog || !list || !password || !phrase || !error || !confirm || !cancel || !picked) return;
  let working = false;
  let startText = "";

  const say = (text: string): void => {
    error.textContent = text;
    error.hidden = text === "";
  };
  /** The dialog has three faces: what will be synced, the list of projects, and a phrase that was just made. */
  let shown: "choose" | "pick" | "made" = "choose";
  const face = (next: typeof shown, made = ""): void => {
    shown = next;
    for (const name of ["choose", "pick", "made"]) el(`memory-${name}`)!.hidden = name !== next;
    el("memory-made-phrase")!.textContent = made;
    confirm.hidden = next !== "choose";
    picked.hidden = next !== "pick";
    cancel.hidden = next === "pick";
    cancel.textContent = next === "made" ? i18n.t("settings.memory.close") : i18n.t("settings.memory.cancel");
    if (next !== "choose") return;
    const boxes = [...list.querySelectorAll<HTMLInputElement>("input:checked")];
    el("memory-chosen")!.textContent = chosenText(boxes.map((box) => box.nextElementSibling?.textContent ?? ""));
    el("memory-copied")!.hidden = boxes.every((box) => box.disabled); // those are in the folder already
  };

  el("btn-memory-add")?.addEventListener("click", () => {
    void (async () => {
      const [found, { status }] = await Promise.all([invoke<Projects>("memory_projects"), invoke<Overview>("memory_overview")]);
      list.replaceChildren(...projectRows(found.projects));
      el("memory-folder")!.textContent = found.folder;
      startText = i18n.t(status ? "settings.memory.confirm_add" : "settings.memory.confirm");
      confirm.textContent = startText;
      el("memory-careful")!.hidden = status !== null;
      password.placeholder = i18n.t("settings.memory.password");
      phrase.placeholder = i18n.t("settings.memory.phrase");
      phrase.hidden = true;
      phrase.value = "";
      say("");
      face(status ? "pick" : "choose"); // adding starts with which ones
      dialog.showModal();
    })().catch(console.error);
  });

  const run = async (): Promise<void> => {
    const ids = [...list.querySelectorAll<HTMLInputElement>("input:checked")].map((box) => box.value);
    if (ids.length === 0) return say(i18n.t("settings.memory.choose_one"));
    if (password.value === "") return password.focus();
    const account = await email();
    if (!account) return;
    say("");
    working = true;
    confirm.disabled = cancel.disabled = true;
    confirm.textContent = i18n.t("settings.memory.adding");
    try {
      const added = await invoke<Added>("memory_add", {
        email: account,
        password: password.value,
        ids,
        phrase: phrase.hidden ? null : phrase.value,
      });
      if (added.needs_phrase) {
        phrase.hidden = false;
        phrase.focus();
        say(i18n.t("settings.memory.needs_phrase"));
      } else if (added.made) face("made", added.made);
      else dialog.close();
    } catch (e) {
      console.error("[memory] not added:", e);
      say(explain(e));
    } finally {
      working = false;
      confirm.disabled = cancel.disabled = false;
      confirm.textContent = startText;
      await draw();
    }
  };
  confirm.addEventListener("click", () => {
    if (!working) void run().catch(console.error);
  });
  cancel.addEventListener("click", () => dialog.close());
  el("btn-memory-pick")?.addEventListener("click", () => face("pick"));
  picked.addEventListener("click", () => {
    say("");
    face("choose");
  });
  dialog.addEventListener("cancel", (e) => {
    if (working) e.preventDefault(); // Esc
    else if (shown === "pick") {
      e.preventDefault();
      face("choose");
    }
  });
  // Outside the dialog. Not while the phrase is up: it is easily lost. `mousedown`, so that selecting text
  // and letting go outside does not count.
  dialog.addEventListener("mousedown", (e) => {
    if (e.target === dialog && !working && shown !== "made") dialog.close();
  });
  dialog.addEventListener("close", () => {
    password.value = "";
    el("memory-made-phrase")!.textContent = "";
  });

  el("btn-memory-stop")?.addEventListener("click", () => {
    void invoke("memory_stop").then(draw).catch(console.error);
  });
  el("btn-memory-phrase")?.addEventListener("click", () => {
    const shown = el("memory-phrase-shown");
    if (!shown) return;
    if (!shown.classList.toggle("hidden")) {
      void invoke<string>("memory_phrase").then((text) => (shown.textContent = text)).catch(console.error);
    } else shown.textContent = "";
  });

  void listen("memory-changed", () => void draw().catch(console.error));
  void draw().catch(console.error);
}
