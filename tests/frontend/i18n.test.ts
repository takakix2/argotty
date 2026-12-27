import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import en from "../../src/locales/en.json";
import ja from "../../src/locales/ja.json";

// What is pinned here is not the wording but that wording goes through the dictionary.
//
// A hardcoded label (for instance in a context menu) stays in one language whatever the app is set to. It runs,
// type-checks and slips past review, so a test reads the sources.
//
// The boundary is where the text appears:
//
//   DOM (settings, menus, tooltips, overlays) → translate. This is what is checked.
//   Terminal (text written to xterm)          → stays English. Not checked.
//
// So CLI help and terminal messages written in English are not leaks. The terminal is a Unix surface and its
// words match `git`, `ssh` and `ls` (translating them would break grep and scripts).

const SRC_DIR = join(import.meta.dir, "..", "..", "src");

/** Japanese (hiragana, katakana, kanji). English wording is not detected. */
const CJK = /[぀-ヿ一-龯]/;

/**
 * The ways of writing that put a string on screen (DOM). Add new ones here: a missing pattern never fails (for
 * example `title:` without `.title =` would miss a tooltip).
 */
const LABEL_PATTERNS = [
  /\blabel\s*:\s*"([^"]*)"/g,
  /\.textContent\s*=\s*"([^"]*)"/g,
  /\.innerHTML\s*=\s*"([^"]*)"/g,
  /\.placeholder\s*=\s*"([^"]*)"/g,
  /\.title\s*=\s*"([^"]*)"/g,
  /\btitle\s*:\s*"([^"]*)"/g,
];

function sourceFiles(): string[] {
  return readdirSync(SRC_DIR)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => join(SRC_DIR, f));
}

/** Drops line comments, so that Japanese in comments does not match. */
function withoutComments(source: string): string {
  return source
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}

describe("i18n", () => {
  test("labels on screen are not written in Japanese directly (they go through the dictionary)", () => {
    const offenders: string[] = [];

    for (const file of sourceFiles()) {
      const source = withoutComments(readFileSync(file, "utf8"));
      for (const pattern of LABEL_PATTERNS) {
        for (const m of source.matchAll(pattern)) {
          if (CJK.test(m[1])) offenders.push(`${file.split("/").pop()}: ${m[0]}`);
        }
      }
    }

    // On failure, move the string into locales/{en,ja}.json and use `i18n.t(key)`.
    expect(offenders).toEqual([]);
  });

  test("en and ja have the same set of keys", () => {
    const enKeys = Object.keys(en).sort();
    const jaKeys = Object.keys(ja).sort();

    // A key in only one file either shows in English or shows the key name. Both break silently on screen, so
    // fail here.
    expect(jaKeys.filter((k) => !enKeys.includes(k))).toEqual([]);
    expect(enKeys.filter((k) => !jaKeys.includes(k))).toEqual([]);
  });

  test("every key the code asks for is in the dictionary", () => {
    const known = new Set(Object.keys(en));
    const missing: string[] = [];

    for (const file of sourceFiles()) {
      const source = withoutComments(readFileSync(file, "utf8"));
      for (const m of source.matchAll(/\bi18n\.t\(\s*"([^"]+)"/g)) {
        if (!known.has(m[1])) missing.push(`${file.split("/").pop()}: ${m[1]}`);
      }
    }

    // A misspelling raises no error: `t()` returns an unknown key **as is**, so the screen just shows
    // `pane.menu.split_rihgt`. It works, so nobody notices.
    expect(missing).toEqual([]);
  });

  // The reverse of the above. Without it, strings of removed features stay forever: nobody looks them up, so
  // nothing breaks.
  //
  // It searches the whole text for the key name (not only `t("…")`): keys are also looked up inside ternaries,
  // such as `i18n.t(multi ? "pane.menu.close_pane" : "pane.menu.close_tab")`. A key merely mentioned in a
  // comment also counts as used, which is fine: the aim is catching forgotten deletions.
  test("no key is left in the dictionary that nobody asks for", () => {
    const haystack = [
      ...sourceFiles().map((f) => readFileSync(f, "utf8")),
      readFileSync(join(import.meta.dir, "..", "..", "index.html"), "utf8"),
    ].join("\n");

    const orphans = Object.keys(en).filter((k) => !haystack.includes(k));

    // `index.html` is included because many keys are used through `data-i18n` attributes.
    expect(orphans).toEqual([]);
  });
});
