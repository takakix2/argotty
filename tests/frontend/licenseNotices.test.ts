import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Pins the third-party license index (`THIRD-PARTY-NOTICES.json`).
//
// It is generated (`.md` and `.json` from the same assembly) and read by the app's settings screen; changing
// only one side breaks quietly, so the shape is pinned against the real file.
//
// Counts move as dependencies change, so no exact numbers are baked in (a check that fails on every change
// gets ignored). It checks structure and what must never be missing.
//
// What must never be missing is the notice: MIT requires the copyright and permission notices in all copies, so
// "every package has license text" and "copyright lines are preserved" must always hold. The generator writes
// nothing if a package lacks its text (text is added from upstream by hand).

const doc = JSON.parse(
  readFileSync(join(import.meta.dir, "..", "..", "public", "THIRD-PARTY-NOTICES.json"), "utf8"),
) as {
  v: number;
  subject: string;
  counts: { crates: number; npm: number };
  licenses: { id: number; name: string; file: string; text: string }[];
  packages: {
    ecosystem: string; name: string; version: string; spdx: string; url: string;
    licenses: { id: number; path: string }[]; copyright: string[];
  }[];
};

describe("index of third-party licenses", () => {
  // The npm packages bundled into the app (xterm.js, addons, Tauri JS) are easy to leave out of the generator
  // without anything failing, so every `dependencies` entry of `package.json` must be listed by name.
  test("every npm part that goes into the bundle is listed", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as {
      dependencies: Record<string, string>;
    };
    const listed = new Set(doc.packages.filter((p) => p.ecosystem === "npm").map((p) => p.name));
    expect(doc.counts.npm).toBeGreaterThan(0);
    for (const name of Object.keys(pkg.dependencies)) expect(listed.has(name), name).toBe(true);
  });

  test("it can be read (positive control)", () => {
    // If this is empty, the checks below still pass with "0 violations": assert that it was read first.
    expect(doc.v).toBe(2);
    expect(doc.licenses.length).toBeGreaterThan(50);
    expect(doc.packages.length).toBeGreaterThan(300);
    expect(doc.counts.crates + doc.counts.npm).toBe(doc.packages.length);
  });

  test("the text a package points to always exists", () => {
    // A broken index only shows up as a row without "Show license": the notice disappears quietly.
    const ids = new Set(doc.licenses.map((l) => l.id));
    const dangling = doc.packages
      .filter((p) => p.licenses.length === 0 || p.licenses.some((l) => !ids.has(l.id)))
      .map((p) => `${p.name} ${p.version} → ${p.licenses.map((l) => l.id).join(",")}`);
    expect(dangling).toEqual([]);
  });

  test("no text is empty; only one known entry is very short", () => {
    expect(doc.licenses.filter((l) => !l.text.trim()).map((l) => l.name)).toEqual([]);

    // `typenum 1.19.0` ships a `LICENSE` with only the 17 characters "MIT OR Apache-2.0" instead of the text
    // (an instruction to pick one). The text must not be made up, so the generator emits it as is. It is pinned
    // by name so that a new one is noticed (loosening the threshold would also pass a notice gone missing).
    const short = doc.licenses.filter((l) => l.text.trim().length < 100).map((l) => l.name);
    expect(short).toEqual(["MIT OR Apache-2.0"]);
  });

  test("dual-licensed crates have several texts (the first is not overwritten)", () => {
    // None at all would suggest they are overwritten when bundled.
    expect(doc.packages.filter((p) => p.licenses.length > 1).length).toBeGreaterThan(100);
  });

  test("copyright lines are kept", () => {
    // MIT text cannot be shared with copyright lines in it, so they are held per crate.
    // Not all crates have them (some texts have no copyright line), so check that the share of MIT packages
    // without
    // any copyright line is not abnormal.
    const mitIds = new Set(
      doc.licenses.filter((l) => l.name === "MIT License").map((l) => l.id),
    );
    const mitPkgs = doc.packages.filter((p) => p.licenses.some((l) => mitIds.has(l.id)));
    expect(mitPkgs.length).toBeGreaterThan(100);
    const withCopyright = mitPkgs.filter((p) => p.copyright.length > 0).length;
    expect(withCopyright).toBeGreaterThan(mitPkgs.length / 2);
  });

  test("SPDX is each crate's own declaration, not the union of the group", () => {
    // The failure this guards against: handing each package the union of the declarations of all crates sharing
    // the same license text, so that the screen shows e.g.
    //     adler2 2.0.1  (MIT OR Apache-2.0) AND Unicode-3.0, 0BSD OR MIT OR Apache-2.0, …
    // including other crates' terms. The right value is just `0BSD OR MIT OR Apache-2.0`.
    //
    // Grouping is fine in the `.md`, which is organized by shared text; the index is organized by package, so
    // the generator hands out `spdx_by_crate` (each crate's own metadata). The breakage would only be visible
    // on screen: the index would be well formed and the URL, text and copyright checks would pass.
    //
    // The check looks for a comma: SPDX expressions have only `OR` / `AND` / `WITH` and parentheses, so `, `
    // means several expressions were joined. Length is no measure: `aws-lc-sys` really declares 131 characters.
    // several expressions were joined. Do not measure length: `aws-lc-sys` really declares 131 characters.
    const aggregated = doc.packages
      .filter((p) => p.spdx.includes(", "))
      .map((p) => `${p.name} ${p.version} → ${p.spdx}`);
    expect(aggregated).toEqual([]);

    // Positive control: all-empty values would also pass "0 violations" above.
    expect(doc.packages.filter((p) => p.spdx.trim()).length).toBeGreaterThan(300);

  });

  test("the source URL is known for almost every crate", () => {
    // Many crates have no `homepage`, so the generator falls back to `repository`. A failure here only makes links
    // disappear quietly, hence a share check.
    const withUrl = doc.packages.filter((p) => p.url).length;
    expect(withUrl).toBeGreaterThan(doc.packages.length * 0.9);
  });
});

// ─── Do not call 0BSD ISC ───
//
// 0BSD is ISC with one sentence removed: the "keep the copyright notice in all copies" proviso after
// `Permission to use, copy, modify, and/or distribute … is hereby granted`. So the generator's `TEXT_MARKERS`
// (a list of positive substrings) cannot express it, and `adler2`'s 0BSD text can come out as `ISC License`.
//
// Calling 0BSD ISC states a stricter duty than real; calling ISC 0BSD is the dangerous direction. Check both.
//
// Normalize the text first, or this check lies. Two ways it goes wrong:
//   1. Raw substring match: the proviso spans lines, so real ISC looks like 0BSD.
//   2. Only collapsing whitespace: texts where every line starts with `// ` (`untrusted`'s `LICENSE.txt`)
//      become `above // copyright` and the proviso no longer matches.
// The positive control below pins that shape.

/** Strip leading comment markers and collapse whitespace (same job as the generator's `flatten`). */
function flatten(text: string): string {
  return text
    .split("\n")
    .map((ln) => ln.replace(/^\s*(\/\/+|#+|\*+|;+)\s?/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const ISC_PROVISO = "provided that the above copyright notice";

describe("0BSD and ISC are not confused", () => {
  test("the check itself works (positive control)", () => {
    // The test below could pass even if `flatten` did nothing useful: check against the real shapes first.
    expect(flatten("above\ncopyright")).toBe("above copyright");
    expect(flatten("// above\n// copyright")).toBe("above copyright");
  });

  test("every text that calls itself ISC has the retention clause", () => {
    // The desktop dependencies currently include no ISC crate, so this takes effect the day one is added; the
    // normalization itself is covered by the positive control above.
    const isc = doc.licenses.filter((l) => l.name === "ISC License");
    expect(isc.filter((l) => !flatten(l.text).includes(ISC_PROVISO)).map((l) => l.file))
      .toEqual([]);
  });

  test("no text that calls itself 0BSD has the retention clause", () => {
    // Stops the opposite error (calling ISC 0BSD, which states a looser duty than real).
    const zero = doc.licenses.filter((l) => l.name.includes("0BSD"));
    expect(zero.length).toBeGreaterThan(0);
    expect(zero.filter((l) => flatten(l.text).includes(ISC_PROVISO)).map((l) => l.file))
      .toEqual([]);
  });
});

// ─── The shape of source URLs ───
//
// A URL can exist and still not open, and nothing shows it on screen. `open_link` (`links.rs`) accepts only
// `http://` and `https://`, and some platform URL parsers reject what `new URL()` accepts, such as spaces.
// So require the narrow form that works everywhere: http(s), visible ASCII, no spaces. The list is
// regenerated when dependencies change, so this catches an odd `homepage` when it arrives.

/** Whether the URL can be handed to an external browser. See above for why each condition. */
function isOpenableOnIOS(url: string): boolean {
  // Only the two schemes `open_link` (`is_web_link` in `links.rs`) accepts.
  if (!/^https?:\/\//i.test(url)) return false;
  // A form that stricter URL parsers accept: visible ASCII only (no spaces, control characters or non-ASCII).
  if (!/^[\x21-\x7e]+$/.test(url)) return false;
  // A scheme with nothing after it (`https://`) does nothing.
  if (/^https?:\/\/$/.test(url)) return false;
  return true;
}

describe("source URLs have a shape that can be handed to an external browser", () => {
  test("the check itself works (positive control)", () => {
    // Without this, an `isOpenableOnIOS` that always returns true would pass the test below.
    expect(isOpenableOnIOS("https://github.com/rust-lang/rust")).toBe(true);
    expect(isOpenableOnIOS("http://example.com/x")).toBe(true);

    const rejected = [
      "https://example.com/a b",      // space: stricter parsers refuse it (JS `new URL` accepts it)
      "git://github.com/x/y",         // scheme out of scope
      "ssh://git@example.com/x",      // same
      "github.com/x/y",               // no scheme: treated as relative
      "https://例え.テスト/",           // non-ASCII (not punycode)
      "https://",                     // nothing after the scheme
      "",                             // empty
    ];
    expect(rejected.filter(isOpenableOnIOS)).toEqual([]);
  });

  test("every URL in the index has that shape", () => {
    const targets = doc.packages.filter((p) => p.url);
    // Positive control: if 0, "0 violations" below checks nothing.
    expect(targets.length).toBeGreaterThan(300);

    const bad = targets
      .filter((p) => !isOpenableOnIOS(p.url))
      .map((p) => `${p.name} ${p.version} → ${JSON.stringify(p.url)}`);
    expect(bad).toEqual([]);
  });
});
