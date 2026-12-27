// Regression tests for the rule in `strayCompositionEnd.ts`.
//
// The sequences come from a real input method (fcitx5 + Mozc): Mozc's full-width space arrives as an
// "end without a start".
import { describe, expect, test } from "bun:test";
import { type CompositionEdge, nextCompositionGuard } from "../../src/strayCompositionEnd";

/** Feeds a sequence and returns, per event, whether it was blocked. */
function blocks(edges: CompositionEdge[]): boolean[] {
  let state = { open: false };
  return edges.map((edge) => {
    const r = nextCompositionGuard(state, edge);
    state = r.next;
    return r.block;
  });
}

describe("nextCompositionGuard", () => {
  /// Positive control. Without it, an implementation that always blocks would pass the blocking tests.
  test("an ordinary composition (start → end) is not stopped", () => {
    expect(blocks(["compositionstart", "compositionend"])).toEqual([false, false]);
  });

  test("an end that never started is stopped", () => {
    expect(blocks(["compositionend"])).toEqual([true]);
  });

  test("a sequence seen in practice: after composing 「ああ」, Mozc's full-width space arrives as an end only", () => {
    // compositionstart → compositionend "ah" → compositionend full-width space
    expect(blocks(["compositionstart", "compositionend", "compositionend"])).toEqual([false, false, true]);
  });

  test("after stopping one, the next composition passes as usual (the state does not stick)", () => {
    expect(blocks(["compositionend", "compositionstart", "compositionend"])).toEqual([true, false, false]);
  });
});
