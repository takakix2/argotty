import { describe, expect, test } from "bun:test";
import { UNKNOWN_LIMITS, notCarried, withinLimits } from "../../src/spaceLimits";

const FREE = { maxFile: 10 * 1024 * 1024, anyFile: false };
const PLAN = { maxFile: 30 * 1024 * 1024, anyFile: true };

describe("what a space carries (the server's space_plans)", () => {
  test("free: text only, 10 MB a file; a plan: anything, 30 MB", () => {
    const shot = { path: "shot.png", size: 1000, text: false };
    const code = { path: "src/main.rs", size: 1000, text: true };
    const big = { path: "big.log", size: FREE.maxFile + 1, text: true };
    expect([shot, code, big].map((f) => notCarried(f, FREE))).toEqual(["not_text", null, "over_limit"]);
    expect([shot, code, big].map((f) => notCarried(f, PLAN))).toEqual([null, null, null]);
    expect(notCarried({ path: "a.mp4", size: 1, text: false }, PLAN)).toBeNull();
  });

  test("until the server says, everything the scan found is carried", () => {
    expect(notCarried({ path: "shot.png", size: 1e9, text: false }, UNKNOWN_LIMITS)).toBeNull();
  });

  test("withinLimits moves what is not carried to skipped, and leaves the scan alone when nothing is", () => {
    const scan = { dir: "/s", files: [{ path: "a.png", size: 5, text: false }, { path: "b.rs", size: 5, text: true }], skipped: [{ path: "l", reason: "link" }] };
    const out = withinLimits(scan, FREE);
    expect(out.files.map((f) => f.path)).toEqual(["b.rs"]);
    expect(out.skipped).toEqual([{ path: "l", reason: "link" }, { path: "a.png", reason: "not_text" }]);
    expect(out.dir).toBe("/s");
    expect(withinLimits(scan, PLAN)).toBe(scan);
  });
});
