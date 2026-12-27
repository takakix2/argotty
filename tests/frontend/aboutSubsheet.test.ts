import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readStyles } from "./readStyles";

import en from "../../src/locales/en.json";
import ja from "../../src/locales/ja.json";

// Where version, update and licenses live.
//
// They are at the end of the General section: the version (the number opens About), update and license rows.
// The About screen has only the diagnostics box (pasted into bug reports).
//
// Moving these breaks silently:
//   1. Moving the diagnostics box ids makes `populateDiagnostics()` do nothing without any error
//      (`querySelector` returns null and it returns early).
//   2. A broken stacking order puts Credits behind About, so pressing looks like it does nothing.
//
// This checks structure, not looks (spacing and fit are not measured).

const ROOT = join(import.meta.dir, "..", "..");
const HTML = readFileSync(join(ROOT, "index.html"), "utf8");
const CSS = readStyles();

/**
 * Roughly cut the chunk from the start of the element with `id="x"` to where it closes.
 * Nested same-name tags are not counted (both overlays are flat structures directly under a `div`).
 */
function blockOf(id: string): string {
  const start = HTML.indexOf(`id="${id}"`);
  expect(start).toBeGreaterThan(-1);
  // Up to the next overlay or </body> counts as "inside the screen".
  const rest = HTML.slice(start);
  const next = rest.slice(1).search(/<div id="(about|licenses)-overlay"|<\/body>/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

/** Read z-index from `#id { … }`. Takes the last match to pick up overrides after shared blocks. */
function zIndexOf(id: string): number {
  const hits = [...CSS.matchAll(new RegExp(`#${id}[^{]*\\{([^}]*)\\}`, "g"))]
    .map((m) => /z-index:\s*(\d+)/.exec(m[1])?.[1])
    .filter((v): v is string => Boolean(v));
  expect(hits.length).toBeGreaterThan(0);
  return Number(hits[hits.length - 1]);
}

describe("About sub-screen", () => {
  test("the About screen holds only the diagnostics box", () => {
    const about = blockOf("about-overlay");
    // (1) The ids `populateDiagnostics()` looks up.
    expect(about).toContain('id="diag-text"');
    expect(about).toContain('id="diag-copy"');
    // The entry to Credits moved out to General.
    expect(about).not.toContain('id="licenses-open"');
  });

  test("General has the version (the number opens details), update and license [show] rows; Help has none", () => {
    const general = HTML.slice(
      HTML.indexOf('data-cat="general"', HTML.indexOf("<section")),
      HTML.indexOf('data-cat="terminal"', HTML.indexOf("<section")),
    );
    // `aboutPanel.ts` / `updateRow.ts` / `licenses.ts` look these ids up: without them nothing happens, silently.
    for (const id of ["app-version-value", "about-open", "update-label", "update-hint", "btn-update-install", "licenses-open"]) {
      expect(general).toContain(`id="${id}"`);
    }
    const help = HTML.slice(
      HTML.indexOf('data-cat="help"', HTML.indexOf("<section")),
      HTML.indexOf('id="about-overlay"'),
    );
    // They must not come back to Help (detects reverting the move).
    for (const id of ["about-open", "diag-text", "licenses-open"]) {
      expect(help).not.toContain(`id="${id}"`);
    }
  });

  test("the new-version note and [Update] are really gone with `hidden` (shown only when there is one)", () => {
    // The HTML starts with `hidden`, but without a CSS rule nothing disappears (there is no generic `.hidden`
    // in the stylesheets).
    for (const id of ["update-label", "update-hint", "btn-update-install"]) {
      expect(HTML).toMatch(new RegExp(`id="${id}" class="[^"]*\\bhidden\\b`));
    }
    expect(CSS).toMatch(/\.setting-sublabel\.hidden[^{]*\{[^}]*display:\s*none/);
    expect(CSS).toMatch(/\.setting-action-btn\.hidden[^{]*\{[^}]*display:\s*none/);
  });

  // The new-version note sits under the version in small text; do not move it back to its own row.
  test("the new-version note is inside the Version row", () => {
    const row = HTML.slice(HTML.indexOf('id="version-row"'), HTML.indexOf('id="licenses-open"'));
    for (const id of ["app-version-value", "update-label", "btn-update-install"]) {
      expect(row).toContain(`id="${id}"`);
    }
    // Inside `.size-actions` (stacked vertically) [Update] wrapped under the number; use the side-by-side
    // container.
    expect(row).toContain('class="version-actions"');
    expect(row).not.toContain('class="size-actions"');
    expect(CSS).toMatch(/\.version-actions\s*\{[^}]*display:\s*flex[^}]*\}/);
    expect(CSS).not.toMatch(/\.version-actions\s*\{[^}]*flex-direction:\s*column/);
  });

  test("Credits is in front of About (otherwise it looks like pressing does nothing)", () => {
    const about = zIndexOf("about-overlay");
    const credits = zIndexOf("licenses-overlay");
    expect(about).toBeLessThan(credits);
    // Above the settings sheet (100). Pin the order, not the numbers.
    expect(about).toBeGreaterThan(100);
  });

  test("the sub-screen is opaque (translucent, the settings sheet behind would show through)", () => {
    // `--bg-sheet` is `rgba(…, 0.96)`, 4% see-through; the settings sheet uses it together with
    // `backdrop-filter` for frosted glass. A subscreen that takes the color without the blur lets the page
    // behind show through, faintly enough to miss by eye.
    const rule = /#about-overlay,\s*#licenses-overlay\s*\{([^}]*)\}/.exec(CSS);
    expect(rule).not.toBeNull();
    const bg = /background:\s*var\(([^),]*)/.exec(rule![1])?.[1].trim();
    // Not `--bg-app` (nearly black), which would jump in color when opened from the settings sheet: it must be
    // opaque, in the same color as the settings sheet.
    expect(bg).toBe("--bg-sheet-solid");
    // Opaque in every theme (no `rgba(`).
    const solids = [...CSS.matchAll(/--bg-sheet-solid:\s*([^;]+);/g)].map((m) => m[1]);
    expect(solids.length).toBeGreaterThan(0);
    for (const v of solids) expect(v).not.toContain("rgba");
    // Both versions are derived from the same color, so both reference `--bg-sheet-rgb`.
    const sheets = [...CSS.matchAll(/--bg-sheet:\s*([^;]+);/g)].map((m) => m[1]);
    expect(sheets.length).toBe(solids.length);
    for (const v of [...sheets, ...solids]) expect(v).toContain("--bg-sheet-rgb");
  });

  test("the entry's wording is in both dictionaries", () => {
    // `i18n.test.ts` checks `i18n.t("…")` calls but not `data-i18n` attributes, so keys looked up by attribute
    // are covered here. `toHaveProperty` cannot be used: it reads dots as a nested path, and this dictionary
    // has flat keys containing dots.
    const keys = [
      "settings.help.about",
      "settings.general.version",
      "settings.general.version_details",
      "settings.general.update_install",
      "settings.general.licenses",
      "settings.general.licenses_show",
    ];
    for (const k of keys) {
      expect(Object.keys(en)).toContain(k);
      expect(Object.keys(ja)).toContain(k);
    }
    // Place names stay English in both dictionaries; descriptions are translated. The heading and title share
    // one key (`settings.help.about`).
    const en_ = en as Record<string, string>;
    const ja_ = ja as Record<string, string>;
    for (const name of ["settings.help.about", "settings.help.licenses_title"]) {
      expect(ja_[name]).toBe(en_[name]); // names are not translated
    }
    for (const desc of ["settings.general.version", "settings.help.about_version", "settings.general.licenses"]) {
      expect(ja_[desc]).not.toBe(en_[desc]); // descriptions are translated
    }
  });
});
