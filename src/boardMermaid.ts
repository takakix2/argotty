// boardMermaid.ts — turns the board's ```mermaid blocks into diagrams (`board.ts` runs it before drawing).
//
// Purpose: when discussing design with an agent, keep the relationships as a diagram next to the terminal.
// - The library (`mermaid`) is large, so it is loaded only when a diagram exists (dynamic import, a separate
//   chunk).
// - The original `<pre><code>` is kept and only hidden, so [Copy] copies the diagram's source (`boardCopy.ts`).
// - What cannot be drawn stays as text with one line saying why (so the author can fix it).
//
// The board never fetches anything (`![…](…)` images also only from local files, `boardImage.ts`). Mermaid can
// embed images and CSS `url()` in a diagram, so diagrams containing them are not drawn ([`blockedReason`]).
// `securityLevel: "strict"` stops scripts and clicks but not images.

import { i18n } from "./i18n";
import { boardColors } from "./boardFont";
import { effectiveTheme, mixRgbTriple, uiShade } from "./themes";

/** Colors used in diagrams (derived from the terminal color scheme, `mermaidColors`). */
export interface MermaidColors {
  fg: string;
  bg: string;
  accent: string;
  dark: boolean;
}

const SELECTOR = "pre > code.language-mermaid";

/** Whether the section has a diagram (only then is the color scheme part of the redraw key). */
export function hasMermaid(markdown: string): boolean {
  return /^\s*(?:>\s*|[-*+]\s+)*(`{3,}|~{3,})\s*mermaid\b/m.test(markdown);
}

/** The spelling of the first thing that would fetch from outside, or null. */
export function blockedReason(source: string): string | null {
  const m = /\bimg["']?\s*:|<img\b|!\[|\burl\s*\(|@import\b/i.exec(source);
  return m ? m[0] : null;
}

/** Mermaid's `themeVariables`. Mixed colors are opaque (lines run under boxes, so translucency would show
 *  overlap). */
export function mermaidThemeVariables(c: MermaidColors): Record<string, string | boolean> {
  const mix = (amount: number, over = c.fg): string => {
    const rgb = mixRgbTriple(over, c.bg, amount);
    return rgb ? `rgb(${rgb})` : c.bg;
  };
  return {
    darkMode: c.dark,
    background: c.bg,
    primaryColor: mix(0.12),
    primaryTextColor: c.fg,
    primaryBorderColor: mix(0.45),
    secondaryColor: mix(0.2),
    secondaryTextColor: c.fg,
    tertiaryColor: mix(0.06),
    tertiaryTextColor: c.fg,
    lineColor: mix(0.6),
    textColor: c.fg,
    edgeLabelBackground: mix(0.04),
    clusterBkg: mix(0.06),
    clusterBorder: mix(0.3),
    noteBkgColor: mix(0.18, c.accent),
    noteTextColor: c.fg,
    noteBorderColor: mix(0.5, c.accent),
  };
}

function currentColors(): MermaidColors {
  const t = effectiveTheme();
  const { fg, accent } = boardColors(t.terminal);
  return { fg, accent, bg: t.terminal.background || t.bg, dark: uiShade() === "dark" };
}

/** Signature of what decides a diagram's look (color scheme, font). Redraw when it changes. */
export function mermaidSignature(): string {
  const root = document.documentElement.style;
  return JSON.stringify([
    currentColors(),
    root.getPropertyValue("--board-font-size"),
    root.getPropertyValue("--ui-font-family"),
  ]);
}

let serial = 0;

function note(text: string): HTMLElement {
  const e = document.createElement("div");
  e.className = "board-mermaid-note";
  e.textContent = text;
  return e;
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split("\n")[0].trim();

/** Draw the diagrams in `content`. `host` is the element on screen to borrow the font size and family from. */
export async function drawMermaid(content: HTMLElement, host: HTMLElement): Promise<void> {
  const blocks = [...content.querySelectorAll<HTMLElement>(SELECTOR)];
  if (blocks.length === 0) return;
  let mermaid: (typeof import("mermaid"))["default"];
  try {
    mermaid = (await import("mermaid")).default;
  } catch (e) {
    for (const code of blocks) code.parentElement?.after(note(i18n.t("board.mermaid_failed", { reason: firstLine(e) })));
    return;
  }
  const font = getComputedStyle(host);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true, // do not let it add a failure picture to body (we show one line of reason)
    htmlLabels: false, // text as SVG <text> (no HTML inside foreignObject)
    flowchart: { wrappingWidth: 320 }, // the default 200 wraps short CJK sentences midway
    theme: "base",
    fontFamily: font.fontFamily,
    themeVariables: { ...mermaidThemeVariables(currentColors()), fontFamily: font.fontFamily, fontSize: font.fontSize },
  });
  for (const code of blocks) {
    const pre = code.parentElement;
    if (!pre) continue;
    const source = code.textContent ?? "";
    const blocked = blockedReason(source);
    if (blocked) {
      pre.after(note(i18n.t("board.mermaid_blocked", { what: blocked })));
      continue;
    }
    try {
      const { svg } = await mermaid.render(`board-mermaid-${++serial}`, source);
      const figure = document.createElement("div");
      figure.className = "board-mermaid-figure";
      figure.innerHTML = svg; // SVG sanitized by mermaid in strict mode
      const el = figure.querySelector("svg");
      // Pass on the natural width; how far to shrink on a narrow board is decided by CSS
      // (`.board-mermaid-figure svg`).
      const width = el?.viewBox.baseVal?.width;
      if (el && width) {
        el.style.maxWidth = "";
        figure.style.setProperty("--mermaid-width", `${Math.ceil(width)}px`);
      }
      pre.classList.add("board-mermaid");
      pre.append(figure);
    } catch (e) {
      pre.after(note(i18n.t("board.mermaid_failed", { reason: firstLine(e) })));
    }
  }
}
