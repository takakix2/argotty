import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// A record's `event` has the Rheon v1 §4 shape (lowercase kebab-case) and must be a name in the
// rheon-protocol registry.
describe("space log event names", () => {
  const src = readFileSync(new URL("../../src/spaceLog.ts", import.meta.url), "utf8");
  const names = [...src.matchAll(/^\s*\| "([^"]+)"/gm)].map((m) => m[1]);

  test("the list is read", () => {
    expect(names.length).toBeGreaterThan(20);
    expect(names).toContain("synced");
    expect(names).toContain("failed");
  });

  test("every name is kebab-case (what space_log.rs accepts)", () => {
    for (const n of names) expect(n).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });
});
