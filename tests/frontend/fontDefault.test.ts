import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_RUN_FONT_SIZE } from "../../src/themes";

// The default font size is written in two places: the frontend (first run, ⌘0) and Rust (default without
// a config file). They must agree, or the size would depend on how you started.
describe("default terminal font size", () => {
  test("the frontend and Rust agree", () => {
    const rs = readFileSync(join(import.meta.dir, "../../src-tauri/src/config.rs"), "utf8");
    const m = rs.match(/^\s*font_size:\s*(\d+),/m);
    expect(m, "cannot read the default font_size from config.rs (this test would check nothing)").not.toBeNull();
    expect(Number(m![1])).toBe(FIRST_RUN_FONT_SIZE);
  });
  test("is a desktop size", () => {
    expect(FIRST_RUN_FONT_SIZE).toBe(14);
  });
});
