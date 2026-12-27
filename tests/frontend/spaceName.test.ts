import { describe, expect, test } from "bun:test";
import { targetFolder, validSpaceName } from "../../src/spaceName";

describe("names the space can carry (the same line as space_fs.rs valid_part / is_ignored)", () => {
  test("ordinary names, Japanese and spaces inside are fine", () => {
    for (const n of ["notes.md", "写真 1.png", "a b", "v1.2"]) expect(validSpaceName(n)).toBe(true);
  });
  test("names the scan would skip or the server refuses are refused", () => {
    for (const n of ["", " a", "a ", ".hidden", "a.", "~$doc.docx", "x.TMP", "a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b", "a\u0001b"]) {
      expect(validSpaceName(n)).toBe(false);
    }
  });
});

describe("where something new goes (the space tab's + and New folder / New note)", () => {
  test("into the selected folder, beside the selected file, or at the top", () => {
    expect(targetFolder(null)).toBe("");
    expect(targetFolder("store/")).toBe("store");
    expect(targetFolder("store/drafts/")).toBe("store/drafts");
    expect(targetFolder("store/shot.png")).toBe("store");
    expect(targetFolder("shot.png")).toBe("");
  });

  test("a command inside a note goes by the note", () => {
    expect(targetFolder("ops/deploy.md\u0000cmd0")).toBe("ops");
  });
});
