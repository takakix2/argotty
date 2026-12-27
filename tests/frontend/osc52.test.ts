import { describe, expect, test } from "bun:test";
import { clipboardTextFromOsc52 } from "../../src/osc52Rules";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

describe("OSC 52", () => {
  test("the clipboard target gives the text, UTF-8 and newlines included", () => {
    expect(clipboardTextFromOsc52(`c;${b64("コピー\n二行目 🚢")}`)).toBe("コピー\n二行目 🚢");
  });
  test("an empty target and a list with the clipboard in it are the clipboard", () => {
    expect(clipboardTextFromOsc52(`;${b64("a")}`)).toBe("a");
    expect(clipboardTextFromOsc52(`pc;${b64("a")}`)).toBe("a");
    expect(clipboardTextFromOsc52(`s0;${b64("a")}`)).toBe("a");
  });
  test("the primary selection alone is not the clipboard", () => {
    expect(clipboardTextFromOsc52(`p;${b64("a")}`)).toBeNull();
  });
  test("a request to read is refused, and an empty text does not clear", () => {
    expect(clipboardTextFromOsc52("c;?")).toBeNull();
    expect(clipboardTextFromOsc52("c;")).toBeNull();
  });
  test("broken payloads are ignored", () => {
    expect(clipboardTextFromOsc52("c")).toBeNull();
    expect(clipboardTextFromOsc52("c;%%%")).toBeNull();
    expect(clipboardTextFromOsc52(`c;${Buffer.from([0xff, 0xfe]).toString("base64")}`)).toBeNull();
    expect(clipboardTextFromOsc52(`c;${"A".repeat(8 * 1024 * 1024 + 4)}`)).toBeNull();
  });
});
