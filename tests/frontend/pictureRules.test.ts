import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isStorable } from "../../src/pictureRules";

const ROOT = join(import.meta.dir, "..", "..");

describe("background pictures", () => {
  test("a HEIC is always re-encoded, the folder's types may be kept", () => {
    expect(isStorable("data:image/heic;base64,AAAA")).toBe(false);
    expect(isStorable("data:image/heif;base64,AAAA")).toBe(false);
    expect(isStorable("data:image/png;base64,AAAA")).toBe(true);
  });

  test("every type the + button names is one the folder takes", () => {
    const html = readFileSync(join(ROOT, "index.html"), "utf8");
    const accept = /id="bg-image-input" accept="([^"]+)"/.exec(html)![1].split(",");
    const rust = readFileSync(join(ROOT, "src-tauri", "src", "background_images.rs"), "utf8");
    expect(accept.length).toBe(4);
    for (const type of accept) {
      expect(isStorable(`data:${type};base64,`)).toBe(true);
      expect(rust).toContain(`"${type}"`);
    }
  });
});
