// Confirming an update happens inside the row (`src/updateRow.ts`).
//
// On macOS, WKWebView returns false from `window.confirm()` without showing anything unless the app
// implements `runJavaScriptConfirmPanel` (wry does not). A terminal always has a shell running, so confirming
// with `confirm()` would make the Mac update button silently do nothing every time. Linux and Windows show
// their own dialog, so the problem would not be noticed there. Hence two checks:
//   1. no `window.confirm` / `alert` / `prompt` in the UI code (with a positive control);
//   2. the first call is refused with `confirm`, the second is sent with `force: true`.
import { describe, expect, mock, test } from "bun:test";
import { tauriCoreMock } from "./tauriCoreMock";
import { tauriEventMock } from "./tauriEventMock";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mock.module("@tauri-apps/api/core", () => tauriCoreMock());
mock.module("@tauri-apps/api/event", () => tauriEventMock());
// i18n reads localStorage on load (bun test has none).
mock.module("../../src/i18n", () => ({ i18n: { t: (k: string) => k } }));

const { requestInstall } = await import("../../src/updateRow");

const SRC = join(import.meta.dir, "..", "..", "src");
const JS_DIALOG = /\b(?:window\.)?(?:confirm|alert|prompt)\s*\(/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.ts$/.test(e.name) ? [p] : [];
  });
}

describe("no JS dialogs", () => {
  test("the net catches the call form (positive control)", () => {
    expect(JS_DIALOG.test('if (!window.confirm(i18n.t("x"))) return;')).toBe(true);
    expect(JS_DIALOG.test("alert(msg)")).toBe(true);
    expect(JS_DIALOG.test('"settings.general.update_confirm"')).toBe(false);
  });

  test("there is none anywhere in src/", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(10);
    const hits = files.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((line, i) => ({ f, i: i + 1, line }))
        .filter(({ line }) => !/^\s*(\/\/|\*)/.test(line) && JS_DIALOG.test(line)),
    );
    expect(hits).toEqual([]);
  });
});

describe("requestInstall", () => {
  test("with shells running the first press asks, the second installs with force", async () => {
    const seen: boolean[] = [];
    const install = (force: boolean): Promise<void> => {
      seen.push(force);
      return force ? Promise.resolve() : Promise.reject("live_sessions:3");
    };
    expect(await requestInstall(install, false)).toEqual({ kind: "confirm", count: 3 });
    expect(await requestInstall(install, true)).toEqual({ kind: "restarting" });
    expect(seen).toEqual([false, true]);
  });

  test("without shells the first press installs", async () => {
    expect(await requestInstall(() => Promise.resolve(), false)).toEqual({ kind: "restarting" });
  });

  test("other failures are shown as they are (live_sessions after force does not ask again)", async () => {
    expect(await requestInstall(() => Promise.reject("no_update"), false)).toEqual({
      kind: "failed",
      error: "no_update",
    });
    expect(await requestInstall(() => Promise.reject("live_sessions:1"), true)).toEqual({
      kind: "failed",
      error: "live_sessions:1",
    });
  });
});
