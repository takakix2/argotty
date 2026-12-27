import { describe, expect, test } from "bun:test";
import { GitRefresher } from "../../src/gitRefresher";
import { gitLabel } from "../../src/footerLabel";

// The footer's git. Requests are thinned out: one at a time, requests made while one runs fold into
// one, and consecutive runs keep a gap.
describe("GitRefresher", () => {
  function rig() {
    let t = 0;
    const timers: { at: number; fn: () => void }[] = [];
    const resolvers: (() => void)[] = [];
    let runs = 0;
    const r = new GitRefresher(
      () => {
        runs++;
        return new Promise<void>((res) => resolvers.push(res));
      },
      () => t,
      (fn, ms) => {
        timers.push({ at: t + ms, fn });
        return 0 as unknown as ReturnType<typeof setTimeout>;
      },
      500,
    );
    const advance = (ms: number) => {
      t += ms;
      for (const x of timers.splice(0).filter((x) => x.at <= t)) x.fn();
    };
    const finish = async () => {
      resolvers.shift()?.();
      await new Promise((res) => setTimeout(res, 0));
    };
    return { r, advance, finish, runs: () => runs };
  }

  test("the first request runs at once", () => {
    const { r, runs } = rig();
    r.request();
    expect(runs()).toBe(1);
  });

  test("requests while one is running fold into a single run after it", async () => {
    const { r, runs, finish, advance } = rig();
    r.request();
    r.request();
    r.request();
    expect(runs()).toBe(1);
    advance(600);
    await finish();
    expect(runs()).toBe(2); // three requests, only one run after the first
    await finish();
    expect(runs()).toBe(2);
  });

  test("a request right after a run waits for the gap", async () => {
    const { r, runs, finish, advance } = rig();
    r.request();
    await finish();
    advance(100);
    r.request();
    r.request();
    expect(runs()).toBe(1); // 500ms have not passed yet
    advance(400);
    expect(runs()).toBe(2); // after the gap, just once
  });
});

describe("gitLabel", () => {
  const base = { branch: "main", oid: "0123456", ahead: null, behind: null, changed: 0, untracked: 0 };

  test("outside a repo nothing is shown", () => {
    expect(gitLabel(null)).toBe("");
    expect(gitLabel(undefined)).toBe("");
  });

  test("a clean branch is just its name", () => {
    expect(gitLabel(base)).toBe("main");
    expect(gitLabel({ ...base, ahead: 0, behind: 0 })).toBe("main");
  });

  test("ahead, behind, changed and untracked in that order", () => {
    expect(gitLabel({ ...base, ahead: 2, behind: 1, changed: 3, untracked: 1 })).toBe("main ↑2 ↓1 ●3 ?1");
    expect(gitLabel({ ...base, changed: 4 })).toBe("main ●4");
  });

  test("detached shows the commit, a fresh repo the branch alone", () => {
    expect(gitLabel({ ...base, branch: null })).toBe("0123456");
    expect(gitLabel({ ...base, oid: null })).toBe("main");
    expect(gitLabel({ ...base, branch: null, oid: null })).toBe("");
  });
});
