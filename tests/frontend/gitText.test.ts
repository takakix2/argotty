import { describe, expect, test } from "bun:test";
import { diffLineKind, issueCount, issueLineParts } from "../../src/gitText";

// Telling apart the text of the board's changes, history and issues views.
describe("diffLineKind", () => {
  test("added, deleted and hunk lines", () => {
    expect(diffLineKind("+const a = 1;")).toBe("add");
    expect(diffLineKind("-const a = 0;")).toBe("del");
    expect(diffLineKind("@@ -1,3 +1,4 @@ fn main()")).toBe("hunk");
    expect(diffLineKind(" context")).toBe("");
    expect(diffLineKind("")).toBe("");
  });

  test("file headers are meta, not an added or deleted line", () => {
    expect(diffLineKind("+++ b/src/a.ts")).toBe("meta");
    expect(diffLineKind("--- a/src/a.ts")).toBe("meta");
    expect(diffLineKind("diff --git a/x b/x")).toBe("meta");
    expect(diffLineKind("index 1234567..89abcde 100644")).toBe("meta");
    expect(diffLineKind("commit 0123456789abcdef")).toBe("meta");
  });

  test("a deleted line that starts with dashes is still deleted", () => {
    expect(diffLineKind("--x")).toBe("del"); // no space after `--- `
    expect(diffLineKind("++y")).toBe("add");
  });
});

describe("issueCount", () => {
  test("forge list and gh issue list", () => {
    const forge = "   #25    [open  ] —  status line while running\n   #23    [open  ] —  small terminal settings\n\n(2 open, all shown)\n";
    expect(issueCount(forge)).toBe(2);
    const gh = "26\tOPEN\tmacOS: LANG\t\t2026-11-20\n27\tOPEN\tgit\t\t2026-11-20\n";
    expect(issueCount(gh)).toBe(2);
  });

  test("nothing, or text that is not a list", () => {
    expect(issueCount("")).toBe(0);
    expect(issueCount("no token at ~/.config/forge/token\n")).toBe(0);
  });
});

describe("issueLineParts", () => {
  test("forge list and gh issue list lines", () => {
    expect(issueLineParts("   #25    [open  ] —  線")).toEqual({ lead: "   ", label: "#25", number: 25, rest: "    [open  ] —  線" });
    expect(issueLineParts("26\tOPEN\tmacOS: LANG")).toEqual({ lead: "", label: "26", number: 26, rest: "\tOPEN\tmacOS: LANG" });
  });
  test("other lines are left as text", () => {
    expect(issueLineParts("(13 open, all shown)")).toBeNull();
    expect(issueLineParts("")).toBeNull();
    expect(issueLineParts("#0 nothing")).toBeNull();
    expect(issueLineParts("12abc")).toBeNull();
  });
});
