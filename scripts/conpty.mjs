// Fetches Windows ConPTY (`conpty.dll` + `OpenConsole.exe`) to place next to the app's executable.
//
// Why bundle it: `portable-pty` uses a `conpty.dll` next to the executable if there is one, else
// kernel32's ConPTY (the Windows conhost; `portable-pty`'s `win/psuedocon.rs`). The Windows conhost
// answers DA1 (`ESC [ c`) itself (`?61;6;7;21;22;23;24;28;32;42c`, without the 4 for Sixel), so
// programs in the pane never learn that the terminal (xterm.js + addon-image) can draw Sixel (Yazi
// shows no images). The `OpenConsole.exe` started by `conpty.dll` passes the query to the terminal.
// WezTerm and Warp bundle the same two files.
//
// Source: Microsoft's NuGet package `Microsoft.Windows.Console.ConPTY` (microsoft/terminal, MIT; both
// files signed by Microsoft). Version and sha256 are pinned below; change them here to upgrade.
// The binaries are not committed (`src-tauri/binaries/` is in .gitignore).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const CONPTY_VERSION = "1.25.261109001";
const NUPKG_URL =
  `https://api.nuget.org/v3-flatcontainer/microsoft.windows.console.conpty/${CONPTY_VERSION}/` +
  `microsoft.windows.console.conpty.${CONPTY_VERSION}.nupkg`;
const NUPKG_SHA256 = "3d77f535df848e44225c2a8912ac844fecb23f3057732b639f3034b587496f09";

/** Path inside the package and sha256, per architecture. */
const FILES = {
  x64: {
    "conpty.dll": ["runtimes/win-x64/native/conpty.dll", "e971856f89748dc3b458125e9afdd79b5e9574a7c937676116d3cbbd3b71f492"],
    "OpenConsole.exe": ["build/native/runtimes/x64/OpenConsole.exe", "b17e48b07ef153b420f0a6e178bacd31fb4c3390e21ae746586213fc0719a775"],
  },
  arm64: {
    "conpty.dll": ["runtimes/win-arm64/native/conpty.dll", "3608cef830a1c4fbbf3981594ad3f64ebe2df6db98fe43a48a4ca7d2875d8959"],
    "OpenConsole.exe": ["build/native/runtimes/arm64/OpenConsole.exe", "c04334f450b5731930b63a28ac4da8a058367242dbcf2fb9b323ea25e5a23252"],
  },
};

const SRC_TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
/** The MIT license text bundled with them (a verbatim copy of upstream LICENSE, committed). Relative to
 *  `src-tauri`. In `public/` because the license screen (`conptyNotice.ts`) reads the same file. */
export const CONPTY_LICENSE = "../public/licenses/microsoft-terminal-LICENSE.txt";
const LICENSE = CONPTY_LICENSE;

/** Target triple to the package's architecture name. Undefined if not Windows. */
export function conptyArch(triple) {
  if (!triple?.includes("windows")) return undefined;
  if (triple.startsWith("x86_64-")) return "x64";
  if (triple.startsWith("aarch64-")) return "arm64";
  throw new Error(`ConPTY: no package for ${triple}`);
}

/** Where the files go (relative to `src-tauri`; used as `bundle.resources` keys). */
const dirOf = (arch) => `binaries/conpty-${arch}`;

/** The `--config` that adds them to `bundle.resources` (placed next to the executable). */
export function conptyConfig(arch) {
  const d = dirOf(arch);
  return JSON.stringify({
    bundle: {
      resources: {
        [`${d}/conpty.dll`]: "conpty.dll",
        [`${d}/OpenConsole.exe`]: "OpenConsole.exe",
        [LICENSE]: "OpenConsole-LICENSE.txt",
      },
    },
  });
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function fresh(path, want) {
  return existsSync(path) && sha256(readFileSync(path)) === want;
}

/**
 * Puts both files in `src-tauri/binaries/conpty-<arch>/` (nothing to do if present) and returns that folder.
 * Stops if any sha256 differs, so a different file is never bundled silently.
 */
export async function ensureConpty(arch) {
  const out = join(SRC_TAURI, dirOf(arch));
  const want = FILES[arch];
  if (Object.entries(want).every(([name, [, h]]) => fresh(join(out, name), h))) return out;

  console.error(`  … fetching ConPTY ${CONPTY_VERSION} (${arch}) from NuGet`);
  const res = await fetch(NUPKG_URL);
  if (!res.ok) throw new Error(`ConPTY: ${NUPKG_URL} -> HTTP ${res.status}`);
  const pkg = Buffer.from(await res.arrayBuffer());
  const got = sha256(pkg);
  if (got !== NUPKG_SHA256) throw new Error(`ConPTY: nupkg sha256 ${got} (want ${NUPKG_SHA256})`);

  const tmp = mkdtempSync(join(tmpdir(), "argotty-conpty-"));
  try {
    const nupkg = join(tmp, "conpty.zip");
    writeFileSync(nupkg, pkg);
    // Windows `tar` (bsdtar) reads zip; git-bash's GNU tar does not, so name the System32 one rather
    // than using PATH (git-bash may be first).
    const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
    const r = spawnSync(tar, ["-xf", nupkg, "-C", tmp], { stdio: "inherit" });
    if (r.status !== 0) throw new Error(`ConPTY: ${tar} -xf failed (${r.status})`);
    mkdirSync(out, { recursive: true });
    for (const [name, [inPkg, h]] of Object.entries(want)) {
      const src = join(tmp, ...inPkg.split("/"));
      const g = sha256(readFileSync(src));
      if (g !== h) throw new Error(`ConPTY: ${inPkg} sha256 ${g} (want ${h})`);
      copyFileSync(src, join(out, name));
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  console.error(`  ✓ bundling ConPTY ${CONPTY_VERSION} (${arch})`);
  return out;
}

/** For `tauri dev`: copies both files next to the built executable (`target/[<triple>/]debug`). */
export async function placeConptyForDev(arch, target) {
  const from = await ensureConpty(arch);
  const to = join(SRC_TAURI, "target", ...(target ? [target] : []), "debug");
  mkdirSync(to, { recursive: true });
  for (const name of Object.keys(FILES[arch])) copyFileSync(join(from, name), join(to, name));
}
