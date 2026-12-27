// boardGuide.ts: hands the usage of the board to people and agents.
//
// - For people: when the pane's section is empty, one line on the board saying that asking an agent
//   makes content appear here.
// - One button writes it: the one in the board header (left of the pin). It is not in ☰, which is the
//   menu of pane actions.
// - For agents: appends a short English section to the pane's repository's `AGENTS.md` (else
//   `CLAUDE.md`, else a new `AGENTS.md`). The text's source of truth is `src-tauri/src/repo_guide.rs`
//   (`argotty-board guide` / `argotty-space guide` print the same). It covers both the board and the space.
// Before writing, the file and the text are shown and the person who presses decides. Nothing is
// added if it is already there, and nothing is committed.

import { invoke } from "@tauri-apps/api/core";
import { sessions } from "./session";
import { i18n } from "./i18n";

interface Plan {
  file: string;
  exists: boolean;
  hasGuide: boolean;
  section: string;
}

/** The guide to write (`Guide::name` in `repo_guide.rs`): one for both board and space, so neither is missed. */
const GUIDE = "argotty";

const host = (): HTMLElement | null => document.getElementById("board-guide");

function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function p(text: string, cls = "board-guide-note"): HTMLElement {
  const e = document.createElement("div");
  e.className = cls;
  e.textContent = text;
  return e;
}

/** Closes the guide box. */
export function closeGuide(): void {
  const h = host();
  if (!h) return;
  h.classList.add("hidden");
  h.replaceChildren();
  document.getElementById("board-guide-btn")?.classList.remove("active");
  document.removeEventListener("keydown", escCloses, true);
}

/** `actions` are laid out in one row. */
function show(children: HTMLElement[], actions: HTMLButtonElement[] = []): void {
  const h = host();
  if (!h) return;
  // There is no close button: press the guide button again or Esc to close. While open the button
  // looks pressed (like the pin), so pressing it again reads as closing.
  const parts: HTMLElement[] = [...children];
  if (actions.length > 0) {
    const row = document.createElement("div");
    row.className = "board-guide-actions";
    row.append(...actions);
    parts.push(row);
  }
  h.replaceChildren(...parts);
  h.classList.remove("hidden");
  document.getElementById("board-guide-btn")?.classList.add("active");
  document.addEventListener("keydown", escCloses, true);
}

/** Only while open: Esc closes (the way out for keyboard users). */
function escCloses(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.isComposing) return;
  e.preventDefault();
  e.stopPropagation();
  closeGuide();
}

/** "Write the usage into this repository": shows it first. `paneId` is the pane the board is showing. */
export async function offerGuide(paneId: string): Promise<void> {
  const guide = GUIDE;
  // The button is a toggle: if open, just close.
  if (host() && !host()!.classList.contains("hidden")) {
    closeGuide();
    return;
  }
  const cwd = sessions.get(paneId)?.cwd;
  if (!cwd) {
    show([p(i18n.t("board.guide.no_repo"))]);
    return;
  }
  let plan: Plan | null;
  try {
    plan = await invoke<Plan | null>("repo_guide_plan", { guide, cwd });
  } catch (e) {
    show([p(String(e), "board-guide-error")]);
    return;
  }
  if (!plan) {
    show([p(i18n.t("board.guide.no_repo"))]);
    return;
  }
  if (plan.hasGuide) {
    show([p(i18n.t("board.guide.already", { file: plan.file }))]);
    return;
  }
  const what = p(i18n.t(plan.exists ? "board.guide.will_append" : "board.guide.will_create", { file: plan.file }), "board-guide-label");
  const pre = document.createElement("pre");
  pre.className = "board-guide-preview";
  pre.textContent = plan.section;
  const error = p("", "board-guide-error");
  // An existing file gets "append", a missing one "create".
  const write = button(i18n.t(plan.exists ? "board.guide.write" : "board.guide.create"), "board-guide-btn board-guide-primary", () => {
    write.disabled = true;
    void invoke<string>("repo_guide_write", { guide, cwd }).then(
      (file) => show([p(i18n.t("board.guide.written", { file }))]),
      (err: unknown) => {
        write.disabled = false;
        error.textContent = String(err);
      },
    );
  });
  show([what, pre, error], [write]);
}

// The one-line guide shown when the section is empty lives in `boardIntro.ts`.
