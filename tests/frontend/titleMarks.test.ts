import { describe, expect, test } from "bun:test";
import { splitTitleMarks } from "../../src/titleMarks";

describe("symbols in a title are split out (drawn in the UI font)", () => {
  test("Claude Code's spinner and idle mark", () => {
    expect(splitTitleMarks("◐ Claude Code")).toEqual([{ text: "◐", mark: true }, { text: " Claude Code", mark: false }]);
    expect(splitTitleMarks("✳ Claude Code")[0]).toEqual({ text: "✳", mark: true });
    expect(splitTitleMarks("hsh · ⠂ build")).toEqual([
      { text: "hsh · ", mark: false }, { text: "⠂", mark: true }, { text: " build", mark: false },
    ]);
  });
  test("ordinary text, Japanese and the middle dot stay as they are", () => {
    expect(splitTitleMarks("1/1  hsh · vim 日本語")).toEqual([{ text: "1/1  hsh · vim 日本語", mark: false }]);
    expect(splitTitleMarks("")).toEqual([]);
  });
});
