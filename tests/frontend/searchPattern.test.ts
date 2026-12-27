import { describe, expect, test } from "bun:test";
import { searchPattern } from "../../src/search";

const hits = (term: string, text: string) => new RegExp(searchPattern(term), "i").test(text);

describe("searchPattern", () => {
  test("a space finds a non-breaking space and the other way round", () => {
    expect(hits("push して mybox で", "x push\u00a0して\u00a0mybox\u00a0で pull")).toBe(true);
    expect(hits("push\u00a0して", "push して")).toBe(true);
  });

  test("everything else is literal", () => {
    expect(hits("a.b", "a.b")).toBe(true);
    expect(hits("a.b", "axb")).toBe(false);
    for (const s of ["(x)", "[y]", "a+b", "$HOME", "c:\\dir", "a|b", "^z", "{1}", "?", "*", "a/b"]) {
      expect(hits(s, `-- ${s} --`)).toBe(true);
    }
  });
});
