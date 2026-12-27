import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CONPTY_LICENSE_FILE, CONPTY_VERSION, conptyNoticesIndex } from "../../src/conptyNotice";
// @ts-expect-error — a plain .mjs build script, no types
import { CONPTY_LICENSE, CONPTY_VERSION as SHIPPED_VERSION } from "../../scripts/conpty.mjs";

// The ConPTY shipped on Windows is outside the notice generator: check the row the license screen adds.
describe("ConPTY notice", () => {
  const text = readFileSync(new URL(`../../public/${CONPTY_LICENSE_FILE}`, import.meta.url), "utf8");

  test("one row, MIT, with the upstream copyright line and the whole text", () => {
    const doc = conptyNoticesIndex(text);
    expect(doc.packages).toHaveLength(1);
    expect(doc.packages[0].spdx).toBe("MIT");
    expect(doc.packages[0].copyright).toEqual(["Copyright (c) Microsoft Corporation. All rights reserved."]);
    expect(doc.licenses[0].text).toBe(text);
    expect(doc.licenses[0].text).toContain("Permission is hereby granted");
  });

  test("the version shown is the version shipped (scripts/conpty.mjs)", () => {
    expect(CONPTY_VERSION).toBe(SHIPPED_VERSION);
  });

  test("the screen reads the same file the installer ships", () => {
    expect(CONPTY_LICENSE).toBe(`../public/${CONPTY_LICENSE_FILE}`);
  });

  test("a text that could not be read leaves the row out", () => {
    expect(conptyNoticesIndex("").packages).toEqual([]);
  });
});
