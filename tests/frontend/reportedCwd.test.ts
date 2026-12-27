// Where a pane's shell says it is: the payloads of OSC 7 and OSC 9;9 (`src/reportedCwd.ts`).
// The text comes from the pane's output, so the refusals matter as much as the paths.
import { describe, expect, test } from "bun:test";
import { cwdFromOsc7, cwdFromOsc9 } from "../../src/reportedCwd";
import { shortenHome } from "../../src/tabLabel";

describe("cwdFromOsc7", () => {
  test("a file URL gives its path, whatever the host", () => {
    expect(cwdFromOsc7("file://box/home/u/dev")).toBe("/home/u/dev");
    expect(cwdFromOsc7("file:///home/u")).toBe("/home/u");
    expect(cwdFromOsc7("file://localhost/")).toBe("/");
  });

  test("percent-encoding is decoded", () => {
    expect(cwdFromOsc7("file://h/home/u/my%20notes/%E6%97%A5%E6%9C%AC")).toBe("/home/u/my notes/日本");
  });

  test("a path printed without encoding survives a bare percent sign", () => {
    expect(cwdFromOsc7("file://h/home/u/100%")).toBe("/home/u/100%");
  });

  test("a Windows drive path comes out the way Windows spells it", () => {
    expect(cwdFromOsc7("file://box/C:/Users/owner/dev")).toBe("C:\\Users\\owner\\dev");
    expect(cwdFromOsc7("file://box/C:/")).toBe("C:\\");
    // so the tab can shorten it against the home directory the OS reports
    expect(shortenHome(cwdFromOsc7("file://box/C:/Users/owner/dev") ?? "", "C:\\Users\\owner")).toBe("~\\dev");
  });

  test("anything that is not a file URL with a path is refused", () => {
    for (const no of ["", "/home/u", "http://h/home/u", "file://hostonly", "file:/home/u"]) {
      expect(cwdFromOsc7(no)).toBeNull();
    }
  });

  test("a path that could break a tab label or forge a board heading is refused", () => {
    expect(cwdFromOsc7("file://h/home/u%0A## 2/2 <!-- pane:shell-2 -->")).toBeNull(); // a line break
    expect(cwdFromOsc7("file://h/home/u/<!-- pane:shell-2 -->")).toBeNull(); // a comment mark, no line break
    expect(cwdFromOsc7("file://h/home/u/x-->")).toBeNull();
    expect(cwdFromOsc7("file://h/home/%1B[31m")).toBeNull(); // an escape character
    expect(cwdFromOsc7(`file://h/${"a".repeat(5000)}`)).toBeNull();
    // positive control: the same shapes without the offending part are taken
    expect(cwdFromOsc7("file://h/home/u/x--y")).toBe("/home/u/x--y");
    expect(cwdFromOsc7(`file://h/${"a".repeat(100)}`)).toBe(`/${"a".repeat(100)}`);
  });
});

describe("cwdFromOsc9", () => {
  test("9;<path> gives the path, quoted or not", () => {
    expect(cwdFromOsc9('9;"C:\\Users\\owner"')).toBe("C:\\Users\\owner");
    expect(cwdFromOsc9("9;C:\\Users\\owner\\dev")).toBe("C:\\Users\\owner\\dev");
    expect(cwdFromOsc9('9;"C:/Users/owner"')).toBe("C:\\Users\\owner");
    expect(cwdFromOsc9('9;"\\\\server\\share\\x"')).toBe("\\\\server\\share\\x");
    expect(cwdFromOsc9("9;/home/u")).toBe("/home/u");
  });

  test("the other things OSC 9 carries are left alone", () => {
    expect(cwdFromOsc9("4;1;50")).toBeNull(); // progress
    expect(cwdFromOsc9("build finished")).toBeNull(); // a notification
    expect(cwdFromOsc9("9;")).toBeNull();
    expect(cwdFromOsc9("9;relative\\path")).toBeNull();
  });

  test("the same refusals as OSC 7", () => {
    expect(cwdFromOsc9('9;"C:\\x\n## forged"')).toBeNull();
    expect(cwdFromOsc9('9;"C:\\x<!-- pane:shell-2 -->"')).toBeNull();
  });
});
