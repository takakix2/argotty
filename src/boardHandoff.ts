// boardHandoff.ts: the hand-off box on the board (`board_handoff.rs`). Only while an agent is asking with
// `argotty-board take --ask "<label>"`, a "paste <label>" message and a masked input appear above that pane's
// board. Paste and press Enter: Rust puts it in `~/.argo/handoff/`, where the waiting CLI picks it up.
//
// The secret is not kept in UI state: the input is cleared as soon as its value is passed to Rust. The state
// returned from Rust does not contain it either.
// Redraw only when what is shown changes (rebuilding every 500ms would lose a half-pasted value and focus).

import { invoke } from "@tauri-apps/api/core";
import { i18n } from "./i18n";

export interface HandoffState {
  asking: string | null;
  pasted: boolean;
  takenAt: number | null;
}

/** How long "received" stays (then the box disappears). Short, since whoever pressed Enter already knows. */
export const TAKEN_SHOWN_SECS = 20;

export type HandoffView =
  | { kind: "none" }
  | { kind: "ask"; label: string }
  | { kind: "pasted" }
  | { kind: "taken"; at: number };

/** State -> what to show (pure). Asking > waiting to be taken > taken (20 s) > nothing. */
export function handoffView(s: HandoffState | null, nowSecs: number): HandoffView {
  if (!s) return { kind: "none" };
  if (s.asking) return { kind: "ask", label: s.asking };
  if (s.pasted) return { kind: "pasted" };
  if (s.takenAt !== null && nowSecs - s.takenAt >= 0 && nowSecs - s.takenAt < TAKEN_SHOWN_SECS) {
    return { kind: "taken", at: s.takenAt };
  }
  return { kind: "none" };
}

function hhmm(secs: number): string {
  const d = new Date(secs * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

let shownKey = "";
let shownPane = "";
/** The request for which the board was opened when the box appeared (do not reopen for the same one). */
let openedFor = "";

/** Every 500ms (tick in `board.ts`). `pane` identifies the pane shown. A new request opens the board even if
 *  closed (`openBoard`). */
export async function tickHandoff(pane: string, boardOpen: boolean, openBoard: () => void): Promise<void> {
  const host = document.getElementById("board-handoff");
  if (!host) return;
  const state = await invoke<HandoffState>("board_handoff_state", { pane }).catch(() => null);
  const view = handoffView(state, Math.floor(Date.now() / 1000));
  if (view.kind === "ask" && !boardOpen && openedFor !== `${pane}\n${view.label}`) {
    openedFor = `${pane}\n${view.label}`;
    openBoard();
  }
  const key = `${pane}\n${JSON.stringify(view)}\n${i18n.getActiveLanguage()}`;
  if (key === shownKey) return;
  const wasAsking = shownPane === pane && shownKey.includes('"kind":"ask"');
  shownKey = key;
  shownPane = pane;
  render(host, pane, view, !wasAsking);
}

function render(host: HTMLElement, pane: string, view: HandoffView, focusInput: boolean): void {
  host.classList.toggle("hidden", view.kind === "none");
  host.dataset.kind = view.kind;
  if (view.kind === "none") {
    host.replaceChildren();
    return;
  }
  if (view.kind === "pasted" || view.kind === "taken") {
    const p = document.createElement("div");
    p.className = "board-handoff-note";
    p.textContent = view.kind === "pasted" ? i18n.t("board.handoff.pasted") : i18n.t("board.handoff.taken", { time: hhmm(view.at) });
    host.replaceChildren(p);
    return;
  }

  const label = document.createElement("div");
  label.className = "board-handoff-label";
  label.textContent = i18n.t("board.handoff.ask", { label: view.label });

  const form = document.createElement("form");
  form.className = "board-handoff-form";
  const input = document.createElement("input");
  input.type = "password";
  input.className = "board-handoff-input";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("autocapitalize", "off");
  input.placeholder = i18n.t("board.handoff.placeholder");
  input.setAttribute("aria-label", view.label);
  const decline = document.createElement("button");
  decline.type = "button";
  decline.className = "board-handoff-decline";
  decline.textContent = i18n.t("board.handoff.cancel");
  const error = document.createElement("div");
  error.className = "board-handoff-error";
  // No submit button: paste and press Enter. A form with a single input submits on Enter.
  form.append(input, decline);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const value = input.value;
    input.value = ""; // not kept in the UI
    if (!value.trim()) {
      error.textContent = i18n.t("board.handoff.empty");
      return;
    }
    void invoke("board_handoff_put", { pane, value }).then(
      () => { shownKey = ""; },
      (err: unknown) => {
        error.textContent = i18n.t(String(err) === "too-large" ? "board.handoff.too_large" : "board.handoff.failed");
      },
    );
  });
  decline.addEventListener("click", () => {
    input.value = "";
    void invoke("board_handoff_decline", { pane }).then(() => { shownKey = ""; }, () => {});
  });
  // Board keys (j / k / Esc …, `boardGit.ts`) are not read in input fields.

  host.replaceChildren(label, form, error);
  if (focusInput) input.focus();
}
