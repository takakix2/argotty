// What the [Copy] button on board code blocks copies (`src/boardCopy.ts`).
// The trailing newline is not copied, so pasting does not run it (the person presses Enter).
import { describe, expect, mock, test } from "bun:test";

mock.module("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: mock(() => Promise.resolve()),
  // The mock is process-wide: a later test file that imports `readText` must still find the export.
  readText: mock(() => Promise.resolve("")),
}));
// i18n reads localStorage on import (bun test has none).
mock.module("../../src/i18n", () => ({ i18n: { t: (k: string) => k } }));

const { copyTextOf } = await import("../../src/boardCopy");

describe("copyTextOf", () => {
  test("the trailing newline that a code block ends with is not copied", () => {
    expect(copyTextOf("cargo test --workspace\n")).toBe("cargo test --workspace");
    expect(copyTextOf("a\r\n\r\n")).toBe("a");
  });

  test("lines inside and spaces are kept as they are", () => {
    expect(copyTextOf("cd ~/dev\n  ls -la  \n")).toBe("cd ~/dev\n  ls -la  ");
    expect(copyTextOf("  indented")).toBe("  indented");
  });
});
