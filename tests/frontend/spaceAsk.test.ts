import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

// Only the main window touches space sync and its bookkeeping (`src/spaceAsk.ts`). The "one run at a time"
// guard is
// per window, so another window running it on its own would run two at once and download the same file twice.
describe("only the main window runs the space sync", () => {
  const src = new URL("../../src/", import.meta.url);
  const read = (name: string) => readFileSync(new URL(name, src), "utf8");

  test("the settings window asks instead of running it", () => {
    const panel = read("accountPanel.ts");
    expect(panel).not.toContain("requestSpaceSync");
    expect(panel).not.toContain("forgetSpaceState");
    expect(panel).not.toContain('"./cloudSpace"');
    expect(panel).toContain("askSpaceSync()");
    expect(panel).toContain("askSpaceForget()");
  });

  test("cloudSpace is loaded only by the main window's modules", () => {
    // The settings window's entry (settingsWindow.ts and what it loads) must not pull in cloudSpace.
    const users = readdirSync(src)
      .filter((f) => f.endsWith(".ts") && f !== "cloudSpace.ts")
      .filter((f) => /["']\.\/cloudSpace["']/.test(read(f)));
    expect(users.sort()).toEqual(["boardGit.ts", "boardSpace.ts", "main.ts"]);
  });

  test("the main window listens for both asks, and forgetting waits for a running sync", () => {
    const space = read("cloudSpace.ts");
    expect(space).toContain("listen(SPACE_SYNC_EVENT");
    expect(space).toContain("listen(SPACE_FORGET_EVENT");
    expect(space).toMatch(/forgetSpaceState\(\): Promise<void> \{[\s\S]*?while \(running\) await running/);
  });
});
