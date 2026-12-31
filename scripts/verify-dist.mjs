#!/usr/bin/env bun
// Argotty: checks the shipping frontend bundle (dist/) on the built artifact.
//
// It looks at two things: (1) no dev-only traces got in, (2) the patched npm dependencies are in the bundle.
//
// It runs here because `beforeBuildCommand` in `src-tauri/tauri.conf.json` is `bun run build`, so `tauri build`
// always goes through this script.
//
// "Not found" must not count as a pass. Zero hits can mean "really absent" or "the bundle was never looked at"
// (no dist, a glob that matches nothing, a changed extension), and the output is the same. So it first confirms
// that what must be there is there, and only then that what must not be is absent.
//
// It is `.mjs` because bun does not read shebangs on Windows (a `.sh` would break `beforeBuildCommand`).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tty = process.stdout.isTTY;
const R = tty ? "\x1b[31m" : "";
const G = tty ? "\x1b[32m" : "";
const Z = tty ? "\x1b[0m" : "";

let FAILED = 0;
const pass = (...m) => console.log(`${G}✅ PASS${Z} ${m.join(" ")}`);
const fail = (...m) => { console.log(`${R}❌ FAIL${Z} ${m.join(" ")}`); FAILED = 1; };

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const ASSETS = join(DIST, "assets");

/** Files in `dist/assets` with the extension. Empty if there are none: the caller's control catches that. */
function assetsWith(ext) {
  if (!existsSync(ASSETS)) return [];
  return readdirSync(ASSETS)
    .filter((f) => f.endsWith(ext))
    .map((f) => join(ASSETS, f));
}

/** Whether any file in the bundle contains the string. Like `grep -qs`, unreadable files are skipped. */
function bundleHas(needle, exts = [".js"]) {
  for (const ext of exts) {
    for (const f of assetsWith(ext)) {
      try {
        if (readFileSync(f, "utf8").includes(needle)) return true;
      } catch { /* an unreadable file counts as absent */ }
    }
  }
  return false;
}

// ── 1. The bundle exists (control) ──────────────────────
// Without this an empty dist would give zero hits in every search below and look like a pass.
const jsFiles = assetsWith(".js");
if (jsFiles.length === 0) {
  console.log(`${R}no .js in dist/assets${Z} (${DIST}). vite build did not run, or the output directory changed.`);
  console.log("  This check means nothing without reading the bundle, so it exits with an error instead of passing.");
  process.exit(2);
}
if (bundleHas("pty_write")) {
  pass(`the bundle can be read (${jsFiles.length} .js files, includes pty_write)`);
} else {
  console.log(`${R}pty_write is not in the bundle${Z}. This may not be Argotty's dist.`);
  process.exit(2);
}

// ── 2. No dev-only traces ───────────────────────────────
const FORBIDDEN = [
  "kbtrace", // element id / header text of the trace window
  "__argoTrace", // the full-dump hook (attached to window)
  "argotty_dev_log", // the dev window's console forwarded to the terminal (`src/devLog.ts`)
];
for (const needle of FORBIDDEN) {
  if (bundleHas(needle, [".js", ".css"])) {
    fail(`a dev-only trace is in the shipped bundle: ${needle}`);
    console.log("    → gate dev-only tools on import.meta.env.DEV and nothing else");
    console.log("      (an escape hatch such as || localStorage… puts them into production)");
  } else {
    pass(`not present: ${needle}`);
  }
}

// ── 3. Are the patched npm dependencies in the shipping bundle? ─────────────
// A `node_modules` without the patches applied can still build, and nothing about the app's version shows it.
// The `@xterm/xterm` patch has no automated test, so it could go missing unnoticed.
//
// The bundle is checked, not `node_modules`: a stale `node_modules` next to a fresh `dist` is possible.
//
// Markers are chosen by hand. Picking them from a patch automatically does not survive minification (property
// and method names remain, local variable names do not). A patched dependency missing from the table fails, so
// whoever adds a patch has to add a marker here.
const MARKERS = {
  "@xterm/xterm": [
    "_argo229", // marks that a 229 keydown was let through
    "_cursorOffset", // keeps the cursor on its character when its line is rewrapped
  ],
  "@xterm/addon-webgl": ["__argottyNextVersion"], // makes the atlas page version a running number
  "mermaid": [
    String.raw`[^\s<]+|<`, // keeps a bare `>` in flowchart labels ("x >= 50")
    String.raw`(?:(b|strong)|i|em)`, // draws <b> / <i> in labels as bold / italic
  ],
};

let patched = [];
try {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  patched = Object.keys(pkg.patchedDependencies ?? {});
} catch { /* the control below catches it */ }

if (patched.length === 0) {
  fail("cannot read patchedDependencies from package.json (this check would silently do nothing)");
}

for (const spec of patched) {
  // "@xterm/xterm@5.5.0" -> "@xterm/xterm"
  // Scoped names also start with `@`, so cut at the last `@` (like `${spec%@*}`).
  const pkgName = spec.slice(0, spec.lastIndexOf("@"));
  const markers = MARKERS[pkgName];
  if (!markers) {
    fail(`there is a patch but no marker for it: ${pkgName}`);
    console.log("    → add to MARKERS in verify-dist.mjs a spelling that **survives minification** into the bundle");
    continue;
  }
  for (const marker of markers) {
    if (bundleHas(marker)) {
      pass(`patch is in the bundle: ${pkgName} (${marker})`);
    } else {
      fail(`patch is missing from the shipped bundle: ${pkgName} (looked for: ${marker})`);
      if (treeHas(join(ROOT, "node_modules", pkgName), marker)) {
        console.log("    → it is in node_modules, so this is about **bundling**: the marker may not survive");
        console.log("      minification, so choose another spelling for MARKERS");
      } else {
        console.log("    → it is not in node_modules either: **the patch is not applied**. Run `bun install`");
        console.log("      (a patch in the repository and a patch applied on this machine are different facts)");
      }
    }
  }
}

/** Whether the string is anywhere under the tree (like `grep -rqs`). Unreadable entries are skipped. */
function treeHas(dir, needle) {
  let stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      try { if (readFileSync(p, "utf8").includes(needle)) return true; } catch { /* skip */ }
    }
  }
  return false;
}

process.exit(FAILED);
