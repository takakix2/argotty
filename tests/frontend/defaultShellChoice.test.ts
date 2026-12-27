// The default for new panes. Every choice starts something, so the choice itself must be checked.
import { describe, expect, test } from "bun:test";

import { chooseDefaultShell } from "../../src/defaultShellChoice";

describe("default for a new pane", () => {
  test("empty → $SHELL (resolved on the Rust side)", () => {
    expect(chooseDefaultShell("")).toBeUndefined();
  });

  test("only whitespace is the same as empty", () => {
    expect(chooseDefaultShell("   ")).toBeUndefined();
  });

  test('"login" / "$SHELL" go to the same place', () => {
    expect(chooseDefaultShell("login")).toBeUndefined();
    expect(chooseDefaultShell("$SHELL")).toBeUndefined();
  });

  test("a name or an absolute path goes to the PTY as it is", () => {
    expect(chooseDefaultShell("fish")).toBe("fish");
    expect(chooseDefaultShell("/bin/zsh")).toBe("/bin/zsh");
    expect(chooseDefaultShell("pwsh")).toBe("pwsh");
    expect(chooseDefaultShell("hsh")).toBe("hsh");
  });
});
