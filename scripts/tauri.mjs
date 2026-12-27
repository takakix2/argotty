// The entry point of `bun tauri …` (the `"tauri"` script in `package.json`). It is JavaScript because
// bun on Windows cannot run a `.sh` from `package.json`.
//
// For desktop `dev` it restores the real `HOME`: `.cargo/config.toml` forces `HOME` to
// `src-tauri/target/test-home` so tests cannot touch the real one, and `tauri dev` is a `cargo run`, so
// the shell in a pane would inherit the test home. `force = true` can only be overridden with cargo's
// `--config`, as two dotted keys (cargo rejects an inline table there). `build` is left alone.
//
// It also builds the board CLI `argotty-board`. `externalBin` is kept out of `tauri.conf.json`, because
// Tauri's build script would then require the binary on every build of the app, including `cargo test`
// on a fresh clone. Instead:
//   - `build`: a release build copied to `src-tauri/binaries/argotty-board-<triple>`, with
//     `bundle.externalBin` added through `--config`.
//   - `dev`:   a debug build in `src-tauri/target/debug/`, which is first on the pane's PATH.
// With a fake tauri (`ARGOTTY_TAURI_CMD`, used by tests) nothing is built.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { conptyArch, conptyConfig, ensureConpty, placeConptyForDev } from "./conpty.mjs";

const argv = process.argv.slice(2);

// A seam for tests to substitute a fake tauri. Not set in real use.
const [CMD, ...CMD_ARGS] = (process.env.ARGOTTY_TAURI_CMD ?? "bun x tauri").split(" ");

function run(args) {
  const r = spawnSync(CMD, [...CMD_ARGS, ...args], { stdio: "inherit" });
  process.exit(r.status ?? 1);
}

const SRC_TAURI = join(dirname(fileURLToPath(import.meta.url)), "..", "src-tauri");
const FAKE_TAURI = process.env.ARGOTTY_TAURI_CMD !== undefined;
/** The bundled CLIs (all binaries of the `board-cli/` crate), added to `bundle.externalBin`; Tauri appends
 *  `-<triple>` to find them. */
const CLIS = ["argotty-board", "argotty-space"];
export const BOARD_CLI_CONFIG = JSON.stringify({ bundle: { externalBin: CLIS.map((c) => `binaries/${c}`) } });

function cargo(args) {
  const r = spawnSync("cargo", args, { cwd: SRC_TAURI, stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`  ✗ cargo ${args.join(" ")} failed`);
    process.exit(r.status ?? 1);
  }
}

/** The triple to build for (rustc's host without `--target`). */
function tripleOf(target) {
  const triple =
    target ??
    /^host: (\S+)$/m.exec(spawnSync("rustc", ["-vV"], { encoding: "utf8" }).stdout ?? "")?.[1];
  if (!triple) {
    console.error("  ✗ cannot read the host triple from rustc -vV");
    process.exit(1);
  }
  return triple;
}

/** Builds the board CLIs. For release, copies them to `binaries/<name>-<triple>` (the spelling Tauri looks for). */
function bakeBoardCli(release, target) {
  if (FAKE_TAURI) return;
  cargo(["build", "-p", "argotty-board", ...(release ? ["--release"] : []), ...(target ? ["--target", target] : [])]);
  if (!release) return;
  const triple = tripleOf(target);
  const exe = triple.includes("windows") ? ".exe" : "";
  mkdirSync(join(SRC_TAURI, "binaries"), { recursive: true });
  for (const cli of CLIS) {
    const built = join(SRC_TAURI, "target", ...(target ? [target] : []), "release", `${cli}${exe}`);
    copyFileSync(built, join(SRC_TAURI, "binaries", `${cli}-${triple}${exe}`));
    console.error(`  ✓ bundling ${cli} (${triple})`);
  }
}

function targetOf(args) {
  const i = args.indexOf("--target");
  if (i >= 0) return args[i + 1];
  return args.find((a) => a.startsWith("--target="))?.slice("--target=".length);
}

if (argv[0] === "build") {
  const target = targetOf(argv);
  bakeBoardCli(true, target);
  // ConPTY is attached only when building for Windows (`scripts/conpty.mjs`).
  const arch = conptyArch(tripleOf(target));
  if (arch && !FAKE_TAURI) await ensureConpty(arch);
  const conpty = arch ? ["--config", conptyConfig(arch)] : [];
  // The caller's arguments (`--bundles app` etc.) stay as they are; ours go after them, but before `--` (what
  // follows goes to cargo).
  const cut = argv.indexOf("--");
  const head = cut >= 0 ? argv.slice(0, cut) : argv;
  const tail = cut >= 0 ? argv.slice(cut) : [];
  run([...head, "--config", BOARD_CLI_CONFIG, ...conpty, ...tail]);
}

// HOME is touched only when the first argument is `dev`.
if (argv[0] !== "dev") run(argv);

bakeBoardCli(false);
// Put ConPTY next to the dev executable (`target/debug`) too, or dev alone would use Windows' conhost.
{
  const target = targetOf(argv);
  const arch = FAKE_TAURI ? undefined : conptyArch(tripleOf(target));
  if (arch) await placeConptyForDev(arch, target);
}

// Do not add twice: a caller passing the same `--config` has it covered.
if (argv.some((a) => a.includes("env.HOME"))) run(argv);

const realHome = homedir();
console.error(
  `  ✓ tauri dev: restoring the real HOME (${realHome}); tests stay isolated`,
);

// The form differs depending on whether the caller already wrote `--`: what follows goes straight to
// cargo's `run`, and a second `--` cannot be written.
const sep = argv.includes("--") ? [] : ["--"];
run([
  ...argv,
  ...sep,
  "--config",
  // A TOML basic string, so `\` needs escaping: passed raw, `bun tauri dev` fails to start on Windows
  //   (failed to parse value from --config argument `env.HOME.value="C:\Users\..."`; `\U` is a bad escape).
  // `JSON.stringify` output is valid TOML as a basic string (TOML accepts `\\` and `\"`), and on unix
  // nothing changes (no `\` in paths).
  `env.HOME.value=${JSON.stringify(realHome)}`,
  "--config",
  "env.HOME.force=true",
]);
