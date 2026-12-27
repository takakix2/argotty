// How the footer and pane headers are composed (`footerLabel.ts`).
import { describe, expect, test } from "bun:test";
import { paneHeaderLabel, programTitle, ptyRunning, shellLabel } from "../../src/footerLabel";

describe("programTitle", () => {
  /// Positive control: without it, the "discarded" checks would all pass with an implementation that always
  /// returns empty.
  test("claude's title as it is (status marks included)", () => {
    expect(programTitle("✳ セッション開始")).toBe("✳ セッション開始");
    expect(programTitle("vim README.md")).toBe("vim README.md");
  });

  test("drops the user@host form an idle shell sends", () => {
    expect(programTitle("alice@box:~/dev/argotty/src-tauri")).toBe("");
  });

  test("drops the default title of the Windows console (only the executable's path)", () => {
    expect(programTitle("C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toBe("");
    expect(programTitle("C:\\Program Files\\PowerShell\\7\\pwsh.exe")).toBe("");
  });

  /// Control: titles with a name after the path, or that are not paths, are kept (containing `.exe` alone is
  /// not enough to discard).
  test("keeps a title with something after the path, or a bare name", () => {
    expect(programTitle("C:\\WINDOWS\\system32\\cmd.exe - python")).toBe("C:\\WINDOWS\\system32\\cmd.exe - python");
    expect(programTitle("build.exe")).toBe("build.exe");
  });

  test("empty, blank, null and undefined are all \"no title\"", () => {
    expect(programTitle("")).toBe("");
    expect(programTitle("   ")).toBe("");
    expect(programTitle(null)).toBe("");
    expect(programTitle(undefined)).toBe("");
  });
});

describe("paneHeaderLabel", () => {
  test("number plus title when there is one", () => {
    expect(paneHeaderLabel(2, "pty", "◐ セッション開始")).toBe("2  ◐ セッション開始");
  });

  /// Without a title, do not show the number alone (it would leave empty headers).
  test("number plus kind when there is no title", () => {
    expect(paneHeaderLabel(1, "pty", null)).toBe("1  pty");
    expect(paneHeaderLabel(3, "zsh", "")).toBe("3  zsh");
  });

  test("an idle shell's title falls back to the kind (same rule as the footer)", () => {
    expect(paneHeaderLabel(1, "pty", "alice@box:~/dev")).toBe("1  pty");
  });

  test("only the number when the kind is unknown too (no internal words on screen)", () => {
    expect(paneHeaderLabel(4, "", undefined)).toBe("4");
  });
});

describe("shellLabel", () => {
  test("drops the path and keeps the name", () => {
    expect(shellLabel("/bin/bash")).toBe("bash");
    expect(shellLabel("/home/alice/.local/bin/hsh")).toBe("hsh");
    expect(shellLabel("zsh")).toBe("zsh");
  });

  test("Windows spelling (\\ and .exe) becomes a name too", () => {
    expect(shellLabel("powershell.exe")).toBe("powershell");
    expect(shellLabel("C:\\Program Files\\Git\\bin\\bash.EXE")).toBe("bash");
  });

  test("back to pty when nothing was read", () => {
    expect(shellLabel(undefined)).toBe("pty");
    expect(shellLabel(null)).toBe("pty");
    expect(shellLabel("")).toBe("pty");
    expect(shellLabel("   ")).toBe("pty");
  });

  test("the header shows the shell name without a title, and the title with one", () => {
    expect(paneHeaderLabel(1, shellLabel("/bin/bash"))).toBe("1  bash");
    expect(paneHeaderLabel(2, shellLabel("/bin/bash"), "claude-session")).toBe("2  claude-session");
  });
});

describe("ptyRunning", () => {
  test("shows the foreground when it differs from the shell (zsh / vim send no title)", () => {
    expect(ptyRunning("hsh", "zsh", undefined)).toBe("zsh");
    expect(ptyRunning("bash", "vim", null)).toBe("vim");
  });

  test("adds nothing when the foreground is the shell it started", () => {
    expect(ptyRunning("hsh", "hsh", undefined)).toBe("");
    expect(ptyRunning("bash", undefined, undefined)).toBe("");
    expect(ptyRunning("bash", "", undefined)).toBe("");
  });

  test("a title wins (by the foreground alone claude can look like node)", () => {
    expect(ptyRunning("bash", "node", "claude-session")).toBe("claude-session");
  });

  test("a plain PowerShell pane (default title, shell in front) adds nothing", () => {
    expect(ptyRunning("powershell", "powershell", "C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toBe("");
  });

  test("an idle shell's title (user@host…) does not count and falls to the foreground", () => {
    expect(ptyRunning("bash", "zsh", "alice@box:~/dev")).toBe("zsh");
  });
});
