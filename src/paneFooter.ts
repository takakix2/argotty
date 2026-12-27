// paneFooter.ts: the footer (where focus is now) and pane headers.
// State (the shown tab and active pane) comes in as arguments.

import { renderTitleInto } from "./titleMarks";
import { sessions } from "./session";
import { currentSettings } from "./themes";
import { gitLabel, paneHeaderLabel, ptyRunning, shellLabel } from "./footerLabel";
import { refreshGitIfStale } from "./gitStatus";
import { collectLeaves, type LeafNode, type PaneNode } from "./paneTree";

// ─── Status footer (orientation: where focus is now) ──
function ensureFooter(): HTMLElement {
  let f = document.getElementById("pane-status");
  if (!f) {
    f = document.createElement("div");
    f.id = "pane-status";
    document.body.appendChild(f);
  }
  return f;
}

/** Draws the footer as "◫ glyph (a tall span) + text". The text goes in as a textNode (dynamic strings
 *  such as shell names and terminal titles never go through innerHTML). */
function renderFooter(f: HTMLElement, text: string, git = ""): void {
  // The glyph is drawn in CSS (a frame with a centre line, .pane-status-glyph): a font's ◫ depends on
  // baseline and misaligns, and the span keeps the split-pane proportions exact, so it is empty.
  const glyph = document.createElement("span");
  glyph.className = "pane-status-glyph";
  // The git label does not go through the title-symbol handling (UI font, spacing), which would pull
  // symbol and number apart.
  const suffix: Node[] = [];
  if (git) {
    const span = document.createElement("span");
    span.className = "pane-status-git";
    // Branch icon (Powerline U+E0A0), drawn with the bundled Nerd Font so it looks the same on every OS
    // (`⎇` looks like `⌥` on macOS).
    const icon = document.createElement("span");
    icon.className = "pane-status-git-icon";
    icon.textContent = "";
    span.append(icon, document.createTextNode(git));
    suffix.push(span);
  }
  renderTitleInto(f, text, [glyph], suffix); // title symbols (◐ ✳ …) use the UI font (`titleMarks.ts`)
}

/** The pane's kind (shown in the header when there is no title): the shell's name, or whatever else is in
 *  the foreground (the header uses the title first). */
function paneKind(sess: ReturnType<typeof sessions.get>): string {
  if (!sess) return "";
  const shell = shellLabel(sess.ptyShell);
  return ptyRunning(shell, sess.foregroundProcess, null) || shell;
}

/**
 * Redraws the headers of all panes in the shown tab, including inactive ones: that is why headers
 * exist (the footer shows only the active pane).
 * Called from `updateFooter`: on focus move, split, close, and on any pane's OSC 2 via `refreshFooter`.
 */
function updatePaneHeaders(root: PaneNode | null): void {
  if (!root) return;
  const leaves = collectLeaves(root);
  leaves.forEach((leaf, i) => {
    const sess = sessions.get(leaf.sessionId);
    const label = paneHeaderLabel(i + 1, paneKind(sess), sess?.title);
    renderTitleInto(leaf.header, label); // title symbols (◐ ✳ …) use the UI font (`titleMarks.ts`)
    leaf.header.title = label; // the full text can be read when truncated
  });
}

/** Redraws the footer and headers. `root` is the shown tab's tree and `active` its active pane (state of
 *  `panes.ts`). */
export function renderPaneFooter(root: PaneNode | null, active: LeafNode | null): void {
  const f = ensureFooter();
  f.classList.toggle("hidden", !currentSettings.footerVisible); // can be hidden from the ☰ menu
  updatePaneHeaders(root);
  if (!active) {
    renderFooter(f, "");
    return;
  }
  const leaves = collectLeaves(root);
  const idx = leaves.indexOf(active) + 1;
  const n = leaves.length;

  // Pane position as the ◫ glyph plus i/n. The tab name is not repeated (it is in the tab bar), matching
  // the pane menu's glyph vocabulary. Shown even for a single pane (1/1), so the status line is a
  // constant anchor. CSS (.pane-status-glyph) stretches the glyph to look like a vertical split.
  const baseParts = [`${idx}/${n}`];
  const sess = sessions.get(active.sessionId);
  let git = "";

  // status = what is running in this pane now (like tmux's "Work:").
  // The name of the shell that was started, followed by what is running: the title if any, else the
  // foreground process (only if it differs from the shell).
  if (sess) {
    const base = shellLabel(sess.ptyShell);
    const prog = ptyRunning(base, sess.foregroundProcess, sess.title);
    const progShort = prog.length > 30 ? `${prog.slice(0, 30)}…` : prog;
    baseParts.push(progShort ? `${base} · ${progShort}` : base);
    // Git of the current location (`gitStatus.ts`). Re-asks if it has been a while (e.g. right after
    // switching panes).
    if (currentSettings.footerGit) {
      git = gitLabel(sess.git);
      refreshGitIfStale(sess);
    }
  }
  renderFooter(f, baseParts.join("  "), git);
}
