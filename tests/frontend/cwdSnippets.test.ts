// The lines a person copies into their shell (`src/cwdSnippets.ts`), shown in Settings → Help and in the README.
// What is pinned: the two places carry the same text, and what the line would send is something the
// receiving side (`src/reportedCwd.ts`) takes.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CWD_SNIPPETS } from "../../src/cwdSnippets";
import { cwdFromOsc9 } from "../../src/reportedCwd";

const ROOT = join(import.meta.dir, "..", "..");
const README = readFileSync(join(ROOT, "README.md"), "utf8").replace(/\r\n/g, "\n");
const HTML = readFileSync(join(ROOT, "index.html"), "utf8");

describe("the shell lines", () => {
  test("Help and the README show PowerShell only", () => {
    expect(CWD_SNIPPETS.map((s) => s.label.split(" ")[0])).toEqual(["PowerShell"]);
  });

  test("the README has every line exactly as the app shows it", () => {
    for (const s of CWD_SNIPPETS) {
      expect(README).toContain(`\n${s.code}\n`);
    }
    // negative control: the comparison can tell a changed line from the same one
    expect(README).not.toContain(`\n${CWD_SNIPPETS[0].code.replace("9;9", "9;8")}\n`);
  });

  test("each is a single line (pasting it into a pane to try it works)", () => {
    for (const s of CWD_SNIPPETS) expect(s.code).not.toMatch(/[\r\n]/);
  });

  test("Help has the place the list is put, inside the Help section", () => {
    const help = HTML.slice(
      HTML.indexOf('data-cat="help"', HTML.indexOf("<section")),
      HTML.indexOf('id="about-overlay"'),
    );
    expect(help).toContain('id="cwd-help-snippets"');
    expect(help).toContain('data-i18n="settings.help.cwd_hint"');
  });

  // What each line makes the shell send, written out by hand, is something the receiving side accepts.
  // This does not run the shells; it pins that the sequence each line names is the one that is listened for.
  test("what the lines send is what the receiving side takes", () => {
    expect(CWD_SNIPPETS[0].code).toContain("]9;9;");
    expect(cwdFromOsc9('9;"C:\\Users\\owner\\dev"')).toBe("C:\\Users\\owner\\dev");
  });
});
