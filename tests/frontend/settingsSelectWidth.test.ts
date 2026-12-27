import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readStyles } from "./readStyles";

import en from "../../src/locales/en.json";
import ja from "../../src/locales/ja.json";

// Checks that the values in the settings panel's `select`s fit in their boxes. A value that does not fit is
// clipped silently.
//
// The UI font is monospace, so width = characters × advance and no browser is needed. The model test below
// pins it to two measured values. It is an approximation: fallback fonts shift real widths.
//
// Buttons (`.setting-action-btn`) are not checked, since they visibly stick out instead.

const ROOT = join(import.meta.dir, "..", "..");
const CSS = readStyles();
const HTML = readFileSync(join(ROOT, "index.html"), "utf8");

/** The real size of `1rem`. That `html` does not override font-size is pinned by a test below. */
const ROOT_FONT_PX = 16;

/**
 * Ranges counted as full width (advance 1em). Half width is 0.5em.
 *
 * East Asian Width "Ambiguous" is treated as half width (`▁`, `■`, `▏`): the model test below gives 112px for
 * `▁ アンダーライン`, as measured; full width would give 119px.
 */
const FULLWIDTH_RANGES: Array<[number, number]> = [
  [0x1100, 0x115f], // Hangul Jamo
  [0x2e80, 0x303e], // CJK radicals supplement to CJK symbols (including U+3000 ideographic space)
  [0x3041, 0x33ff], // hiragana / katakana / Hangul compatibility / CJK compatibility
  [0x3400, 0x4dbf], // CJK extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa000, 0xa4cf], // Yi
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe30, 0xfe6f], // CJK compatibility forms / small forms
  [0xff00, 0xff60], // fullwidth forms
  [0xffe0, 0xffe6], // fullwidth signs
  [0x20000, 0x3fffd], // SIP
];

function isFullWidth(cp: number): boolean {
  return FULLWIDTH_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

/** String width (px), assuming monospace. */
function textWidthPx(text: string, fontPx: number): number {
  let em = 0;
  for (const ch of text) em += isFullWidth(ch.codePointAt(0)!) ? 1 : 0.5;
  return em * fontPx;
}

/** The body of one CSS rule. Do not write `}` inside it (there is a positive control below). */
function cssRuleBody(selector: string): string {
  const at = CSS.indexOf(`\n${selector} {`);
  if (at < 0) throw new Error(`CSS rule not found: ${selector}`);
  const open = CSS.indexOf("{", at);
  const close = CSS.indexOf("}", open);
  return CSS.slice(open + 1, close);
}

function lengthToPx(value: string, unit: string): number {
  const n = Number(value);
  if (unit === "px") return n;
  if (unit === "rem") return n * ROOT_FONT_PX;
  throw new Error(`unsupported unit: ${value}${unit}`);
}

const SELECT_RULE = cssRuleBody(".setting-select");

function selectMetric(prop: "padding" | "border"): number {
  // padding: 0 24px  /  border: 1px solid var(--border-input)
  const m = SELECT_RULE.match(new RegExp(`\\b${prop}:[^;]*?([\\d.]+)(px|rem)`));
  if (!m) throw new Error(`cannot read ${prop} of .setting-select`);
  return lengthToPx(m[1], m[2]);
}

function controlWidthPx(): number {
  const m = CSS.match(/--settings-control-width:\s*([\d.]+)(rem|px)\s*;/);
  if (!m) throw new Error("cannot read --settings-control-width");
  return lengthToPx(m[1], m[2]);
}

/** Upper limit of the UI font size (the far end of the user's range: the tightest case). */
function maxUiFontPx(): number {
  const tag = HTML.match(/<input[^>]*id="setting-ui-font-size"[^>]*>/);
  if (!tag) throw new Error("UI font size slider not found");
  const m = tag[0].match(/\bmax="(\d+)"/);
  if (!m) throw new Error("cannot read the slider's max");
  return Number(m[1]);
}

// ─── Row label budget ───────────────────────────────────────
//
// This breaks differently from select contents: `.setting-row label` is `flex-shrink: 0`, so a label that is
// too long is not clipped but pushes out and breaks the row, which the check above lets through.
//
// The baseline is 375px, a narrow width that keeps the estimate on the safe side.
//
// The control's width differs per row:
//   select / button … the shared token (--settings-control-width)
//   slider row      … range + gap + the value's min-width
//   toggle row      … the width of .toggle-switch

/** The narrow width the rows are checked at. */
const NARROWEST_VIEWPORT = 375;

/** The first length in the last declaration of `prop` in a CSS rule body (later declarations win). */
function lastLengthIn(body: string, prop: string): number {
  const all = [...body.matchAll(new RegExp(`\\b${prop}\\s*:([^;]*)`, "g"))];
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i][1].match(/([\d.]+)(px|rem)/);
    if (m) return lengthToPx(m[1], m[2]);
  }
  throw new Error(`cannot read ${prop}`);
}

/**
 * The left and right value of a `padding` shorthand.
 *
 * The first length is not the horizontal padding: in `padding: 10px 12px` the first is vertical.
 * Follow the shorthand rules (1: all / 2: [v,h] / 3: [top,h,bottom] / 4: [top,right,bottom,left]).
 */
function horizontalPaddingPx(body: string): number {
  const all = [...body.matchAll(/\bpadding\s*:([^;]*)/g)];
  if (all.length === 0) throw new Error("cannot read padding");
  const parts = all[all.length - 1][1].trim().split(/\s+/);
  const px = (t: string) => {
    if (/^0$/.test(t)) return 0;
    const m = t.match(/^([\d.]+)(px|rem)$/);
    if (!m) throw new Error(`cannot resolve the padding value: ${t}`);
    return lengthToPx(m[1], m[2]);
  };
  if (parts.length === 1) return px(parts[0]);
  return px(parts[1]); // in the 2 to 4 value forms the second is the right side (assuming left = right)
}

/**
 * The width available for "label + control" in a row.
 *
 * Follow the real nesting:
 *
 *   #settings-sheet  border 1px x2
 *     .sheet-content   padding 0 20px
 *       .settings-group  border 1px x2
 *         .setting-row     padding 10px 12px  ← under `.settings-group` the border is none
 */
function rowContentPx(viewport: number): number {
  const sheetBorder = lastLengthIn(cssRuleBody("#settings-sheet"), "border");
  const contentPad = horizontalPaddingPx(cssRuleBody(".sheet-content"));
  const groupBorder = lastLengthIn(cssRuleBody(".settings-group"), "border");
  const rowPad = horizontalPaddingPx(cssRuleBody(".setting-row"));
  return viewport - 2 * (sheetBorder + contentPad + groupBorder + rowPad);
}

type ControlKind = "token" | "slider" | "toggle";

function controlPx(kind: ControlKind): number {
  if (kind === "token") return controlWidthPx();
  if (kind === "toggle") return lastLengthIn(cssRuleBody(".toggle-switch"), "width");
  // Slider row: range width + gap + the value's min-width.
  const ctl = cssRuleBody(".setting-control");
  const range = lastLengthIn(cssRuleBody('.setting-control input[type="range"]'), "width");
  return range + lastLengthIn(ctl, "gap") + lastLengthIn(cssRuleBody(".setting-value"), "min-width");
}

type Row = { key: string; kind: ControlKind };

/**
 * Collects settings rows as "label key × control kind".
 *
 * Delimited by the row itself: "from one label with `for` to the next" runs into the next group, so a toggle
 * row could pick up a distant `.setting-action-btn` and be read as a token row. For the same reason the
 * control is decided by position, not by a priority order: whichever appears first in the segment.
 */
function settingRows(): Row[] {
  const PATTERNS: Array<[ControlKind, RegExp]> = [
    ["token", /class="setting-select"|class="setting-action-btn/],
    ["toggle", /class="toggle-switch"/],
    ["slider", /class="setting-control"/],
  ];
  // Cut at row starts, and close at whichever comes first: the next row, group or section end.
  const chunks = HTML.split(/<div class="setting-row"/).slice(1);
  return chunks.flatMap((raw) => {
    const stop = [/<div class="settings-group"/, /<\/section>/]
      .map((re) => raw.search(re))
      .filter((i) => i >= 0);
    const seg = raw.slice(0, stop.length ? Math.min(...stop) : undefined);

    const key = seg.match(/<label\s+for="[^"]+"\s+data-i18n="([^"]+)"/)?.[1];
    if (!key) return []; // rows whose label does not go through the dictionary (pickers and the like) are out of scope

    const hits = PATTERNS.map(([kind, re]) => [kind, seg.search(re)] as const).filter(
      ([, i]) => i >= 0,
    );
    if (hits.length === 0) return []; // the positive control below notices by count
    const kind = hits.reduce((a, b) => (b[1] < a[1] ? b : a))[0];
    return [{ key, kind }];
  });
}

type Option = { select: string; label: string; where: string };

/** Collects the options of `.setting-select` in `index.html` as the strings displayed. */
function selectOptions(): Option[] {
  const out: Option[] = [];
  const selects = HTML.matchAll(
    /<select\b([^>]*class="setting-select"[^>]*)>([\s\S]*?)<\/select>/g,
  );

  for (const sel of selects) {
    const id = sel[1].match(/id="([^"]+)"/)?.[1] ?? "(no id)";
    for (const opt of sel[2].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)) {
      const key = opt[1].match(/data-i18n="([^"]+)"/)?.[1];
      if (key) {
        // Translated options are measured in both dictionaries (Japanese alone can overflow).
        const dicts: Array<[string, Record<string, string>]> = [
          ["en", en as Record<string, string>],
          ["ja", ja as Record<string, string>],
        ];
        for (const [lang, dict] of dicts) {
          const label = dict[key];
          // Silently skipping a key missing from a dictionary would loosen the check by that much.
          if (label === undefined) throw new Error(`${key} is not in the ${lang} dictionary`);
          out.push({ select: id, label, where: `${lang}:${key}` });
        }
      } else {
        // Untranslated options (font and theme names) appear on screen as they are.
        out.push({ select: id, label: opt[2].trim(), where: "literal" });
      }
    }
  }
  return out;
}

describe("width of the settings selects", () => {
  test("the model matches what was measured (Chromium, 390px)", () => {
    // These two were measured in a browser. Changing the model fails here, so "it fits by calculation"
    // cannot drift away from real layout.
    expect(textWidthPx("システムに従う", 16)).toBe(112);
    expect(textWidthPx("▁ アンダーライン", 14)).toBe(112);
  });

  test("`1rem` is 16px (html does not override font-size)", () => {
    // The rem conversion assumes this. An override would silently shift every calculation.
    const htmlRule = cssRuleBody("html, body");
    expect(htmlRule).toContain("margin"); // positive control: the rule was found
    expect(htmlRule).not.toContain("font-size");
  });

  test("the sizes can be read from the CSS (positive control)", () => {
    // A parser that matches nothing also passes with "0 overflows". Assert first that it read something.
    expect(SELECT_RULE).toContain("padding");
    expect(SELECT_RULE).toContain("width");
    expect(controlWidthPx()).toBeGreaterThan(0);
    expect(selectMetric("padding")).toBeGreaterThan(0);
    expect(selectMetric("border")).toBeGreaterThan(0);
    expect(maxUiFontPx()).toBeGreaterThanOrEqual(12);
  });

  test("no option is missed (positive control)", () => {
    const opts = selectOptions();
    // If these counts drop, suspect that the markup changed and the parser no longer matches.
    expect(new Set(opts.map((o) => o.select)).size).toBeGreaterThanOrEqual(5);
    expect(opts.length).toBeGreaterThanOrEqual(27); // the current count (translated ones counted twice)
  });

  test("every option fits its box (at the largest UI font)", () => {
    const width = controlWidthPx();
    const padding = selectMetric("padding");
    const border = selectMetric("border");
    // box-sizing: border-box, so border and padding are inside the width.
    const room = width - 2 * border - 2 * padding;
    const fontPx = maxUiFontPx();

    const offenders = selectOptions()
      .map((o) => ({ ...o, px: textWidthPx(o.label, fontPx) }))
      .filter((o) => o.px > room)
      .map((o) => `${o.select} [${o.where}] "${o.label}" = ${o.px}px > ${room}px`);

    // When it fails there are three options:
    //   1. shorten the string (cheapest, but the next person hits it again)
    //   2. raise `--settings-control-width` (on narrow windows the label side loses room)
    //   3. left-align instead of centring and cut the left padding to 12px (changes the visual language)
    expect(offenders).toEqual([]);
  });
});

describe("label width of the settings rows", () => {
  test("the sizes can be read from the CSS (positive control)", () => {
    // A parser that matches nothing also passes with "0 overflows". Assert first that it read something.
    const room = rowContentPx(NARROWEST_VIEWPORT);
    expect(room).toBeGreaterThan(200);
    expect(room).toBeLessThan(NARROWEST_VIEWPORT);
    // All three control kinds must be read. If the order token > slider > toggle breaks, one is misread
    // (the order itself is a sanity check of the sizes).
    expect(controlPx("token")).toBeGreaterThan(controlPx("slider"));
    expect(controlPx("slider")).toBeGreaterThan(controlPx("toggle"));
  });

  test("no row is missed (positive control)", () => {
    const rows = settingRows();
    // 11 rows (7 token / 1 toggle / 3 slider).
    // If these drop, suspect that the markup changed and the parser no longer matches.
    expect(rows.length).toBeGreaterThanOrEqual(11);
    // The 7 token rows equal the number of `.setting-select` (a different count giving the same answer).
    expect(rows.filter((r) => r.kind === "token").length).toBe(
      new Set(selectOptions().map((o) => o.select)).size,
    );
    expect(rows.filter((r) => r.kind === "toggle").length).toBeGreaterThanOrEqual(1);
    expect(rows.filter((r) => r.kind === "slider").length).toBeGreaterThanOrEqual(3);
  });

  test("in every row the label and control fit on one line (narrowest screen, largest UI font)", () => {
    const room = rowContentPx(NARROWEST_VIEWPORT);
    const fontPx = maxUiFontPx();
    const dicts: Array<[string, Record<string, string>]> = [
      ["en", en as Record<string, string>],
      ["ja", ja as Record<string, string>],
    ];

    const offenders: string[] = [];
    for (const row of settingRows()) {
      const budget = room - controlPx(row.kind);
      for (const [lang, dict] of dicts) {
        const label = dict[row.key];
        // Silently skipping a key missing from a dictionary would loosen the check by that much.
        if (label === undefined) throw new Error(`${row.key} is not in the ${lang} dictionary`);
        const px = textWidthPx(label, fontPx);
        if (px > budget) {
          offenders.push(
            `${row.key} [${lang}/${row.kind}] "${label}" = ${px}px > ${budget}px (row width ${room}px)`,
          );
        }
      }
    }

    // When it fails, the basic fix is a shorter string. Labels are flex-shrink: 0, so overflow pushes out and
    // breaks the row. Talk to the check above before narrowing the control side.
    expect(offenders).toEqual([]);
  });
});
