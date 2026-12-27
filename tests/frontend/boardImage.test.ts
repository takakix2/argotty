// Images on the board (`src/boardImage.ts`): every reason for not showing one has a sentence in both languages.
import { describe, expect, mock, test } from "bun:test";
import en from "../../src/locales/en.json";
import ja from "../../src/locales/ja.json";

mock.module("../../src/i18n", () => ({ i18n: { t: (k: string) => k } }));
const { reasonKey } = await import("../../src/boardImage");

describe("reasonKey", () => {
  test("every reason has its words in both languages", async () => {
    // The words Rust returns (`board_image.rs`), plus `broken`, which the page adds.
    const rust = await Bun.file("src-tauri/src/board_image.rs").text();
    const codes = new Set([...rust.split("#[cfg(test)]")[0]!.matchAll(/(?:Err\(|ok_or\(|map_err\(\|_\| )"([a-z-]+)"\)/g)].map((m) => m[1]!));
    expect([...codes].sort()).toEqual(["missing", "not-picture", "relative", "remote", "too-big"]);
    for (const code of [...codes, "broken"]) {
      const key = reasonKey(code)!;
      expect((en as Record<string, string>)[key]).toBeTruthy();
      expect((ja as Record<string, string>)[key]).toBeTruthy();
    }
  });
  test("anything else is shown as it is", () => {
    expect(reasonKey("channel closed")).toBeNull();
  });
});
