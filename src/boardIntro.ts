// boardIntro.ts: the intro shown while your own section of the board is empty.
//
// Like vim's `:intro`: a freshly started board is empty (`emptyMine` in `boardDoc.ts`), and while it is, it
// shows the name and version, the main keys and one tip. It disappears when an agent writes to the section.
// The setting "show a guide when the board is empty" (`boardIntro`, like vim's `shortmess+=I`) turns it off.
// Keys come from the same table as Settings → Help (`shortcutKeyMap`, including rebinding), with no copy.
// Tips advance once per launch, so all of them are seen in turn.
// All text goes in through textContent.

import { getVersion } from "@tauri-apps/api/app";
import { i18n } from "./i18n";
import { isMac } from "./platform";
import { shortcutKeyMap } from "./shortcutsHelp";

/** Tip keys, in the order shown. `space` only in builds that show the space. */
const TIPS = [
  "board.intro.tip.drop",
  "board.intro.tip.zoom",
  "board.intro.tip.copy",
  "board.intro.tip.pin",
  "board.intro.tip.space",
  "board.intro.tip.footer",
  "board.intro.tip.guide",
  "board.intro.tip.off",
] as const;
export type TipKey = (typeof TIPS)[number];

/** The tips that can be shown (without the space tip when the space is hidden). */
export function introTips(spaceOn: boolean): TipKey[] {
  return TIPS.filter((k) => spaceOn || k !== "board.intro.tip.space");
}

/** The tip for the `n`th launch (one is shown even if the counter is broken, negative or NaN). */
export function tipFor(n: number, tips: readonly TipKey[]): TipKey {
  const i = Number.isFinite(n) ? Math.abs(Math.trunc(n)) % tips.length : 0;
  return tips[i];
}

/** The keys listed in the intro (row ids of Settings → Help and the keys of their descriptions). */
export const INTRO_KEYS: readonly { id: string; label: string }[] = [
  { id: "board", label: "board.intro.key.board" },
  { id: "focusGit", label: "board.intro.key.git" },
  { id: "splitR", label: "board.intro.key.split" },
  { id: "find", label: "board.intro.key.find" },
  { id: "settings", label: "board.intro.key.settings" },
];

const TIP_COUNTER = "argotty-intro-tip";
let launchTip: number | null = null;

/** This launch's tip number (advanced on first request; localStorage persists across launches). */
function launchTipIndex(): number {
  if (launchTip !== null) return launchTip;
  let n = 0;
  try {
    n = Number(localStorage.getItem(TIP_COUNTER) ?? "0");
    localStorage.setItem(TIP_COUNTER, String((Number.isFinite(n) ? n : 0) + 1));
  } catch {
    // show the first one even without localStorage
  }
  launchTip = Number.isFinite(n) ? n : 0;
  return launchTip;
}

let version = "";
void getVersion().then((v) => { version = v; }).catch(() => {});

/** The key that decides whether to redraw (version known later, setting toggled, language changed). */
export function introSignature(on: boolean): string {
  return on ? `intro:${version}:${i18n.getActiveLanguage()}` : "no-intro";
}

function div(cls: string, text?: string): HTMLDivElement {
  const e = document.createElement("div");
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** The box shown in an empty section. Nothing when `on` is false (the board stays empty). */
export function boardIntro(on: boolean, spaceOn: boolean): HTMLElement | null {
  if (!on) return null;
  const box = div("board-empty-hint");
  box.appendChild(div("board-intro-title", version ? `Argotty ${version}` : "Argotty"));
  box.appendChild(div("board-message", i18n.t("board.guide.empty_hint")));

  const keys = shortcutKeyMap(isMac());
  const list = div("board-intro-keys");
  for (const k of INTRO_KEYS) {
    const combo = k.id === "splitR" ? `${keys.splitR} / ${keys.splitD}` : keys[k.id];
    if (!combo || combo === "—") continue; // unbound keys are left out
    const row = div("board-intro-key");
    row.appendChild(div("board-intro-key-label", i18n.t(k.label)));
    const kbd = document.createElement("kbd");
    kbd.textContent = combo;
    row.appendChild(kbd);
    list.appendChild(row);
  }
  box.appendChild(list);

  const tip = tipFor(launchTipIndex(), introTips(spaceOn));
  // Labelled "Tips" so that it reads as a changing hint.
  box.appendChild(div("board-intro-tip", `💡Tips ${i18n.t(tip, { zoom: keys.fontZoom ?? "" })}`));
  return box;
}
