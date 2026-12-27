import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { PASS_MS, keepPass, passHolds, pluginsAllowed } from "../../src/pluginPass";

const NOW = 1_800_000_000_000;

describe("passHolds", () => {
  test("holds until the time it was given for, without asking anyone", () => {
    const kept = String(NOW + PASS_MS);
    expect(passHolds(kept, NOW)).toBe(true);
    expect(passHolds(kept, NOW + PASS_MS - 1)).toBe(true);
    expect(passHolds(kept, NOW + PASS_MS)).toBe(false);
  });

  test("nobody was ever told 'paid', or the note is unreadable", () => {
    for (const kept of [null, "", "yes", "NaN"]) expect(passHolds(kept, NOW)).toBe(false);
  });

  test("a pass longer than any we give does not hold", () => {
    expect(passHolds(String(NOW + PASS_MS + 1), NOW)).toBe(false);
    expect(passHolds("Infinity", NOW)).toBe(false);
  });
});

describe("keepPass", () => {
  const kept = new Map<string, string>();
  // Newer Bun has a read-only localStorage: replace the property instead of assigning to it.
  const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  beforeEach(() => {
    kept.clear();
    const fake = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    } as Storage;
    Object.defineProperty(globalThis, "localStorage", { value: fake, configurable: true, writable: true });
  });
  afterAll(() => {
    if (had) Object.defineProperty(globalThis, "localStorage", had);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  test("closed until the server says paid; then open, and asks for a reload only when that changes", () => {
    expect(pluginsAllowed(NOW)).toBe(false);
    expect(keepPass(true, NOW)).toBe(true);
    expect(pluginsAllowed(NOW)).toBe(true);
    expect(keepPass(true, NOW + 1000)).toBe(false);
    expect(pluginsAllowed(NOW + PASS_MS)).toBe(true); // the second answer counts from its own day
  });

  test("a clear 'not paid' closes at once", () => {
    keepPass(true, NOW);
    expect(keepPass(false, NOW + 1)).toBe(true);
    expect(pluginsAllowed(NOW + 1)).toBe(false);
    expect(keepPass(false, NOW + 2)).toBe(false);
  });
});
