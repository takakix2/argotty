// The `cols × rows` flash at the center of a pane (sizeReadout.ts): it must not flicker when size signals wobble.
import { describe, expect, test } from "bun:test";

// There is no DOM, so provide fakes for only what is used.
(globalThis as unknown as { window: typeof globalThis }).window = globalThis;

interface FakeEl {
  className: string;
  textContent: string;
  classList: { add(c: string): void; remove(c: string): void; contains(c: string): boolean };
}

function fakeEl(): FakeEl {
  const set = new Set<string>();
  return {
    className: "",
    textContent: "",
    classList: { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c) },
  };
}

(globalThis as unknown as { document: unknown }).document = { createElement: () => fakeEl() };

function fakePane() {
  let overlay: FakeEl | null = null;
  return {
    isConnected: true,
    offsetParent: {},
    querySelector: () => overlay,
    appendChild: (el: FakeEl) => (overlay = el),
    get overlay() {
      return overlay;
    },
  };
}

const { flashPaneSize } = await import("../../src/sizeReadout");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Pane = Parameters<typeof flashPaneSize>[0];

describe("pane size flash", () => {
  test("the first size is the baseline, a later change shows once it settles", async () => {
    const pane = fakePane();
    flashPaneSize(pane as unknown as Pane, 80, 24);
    await wait(160);
    expect(pane.overlay).toBeNull(); // the first settled size is only the baseline

    flashPaneSize(pane as unknown as Pane, 100, 24);
    expect(pane.overlay).toBeNull(); // nothing until it settles
    await wait(160);
    expect(pane.overlay?.textContent).toBe("100 × 24");
    expect(pane.overlay?.classList.contains("show")).toBe(true);
  });

  test("a wobble that returns to the same size shows nothing", async () => {
    const pane = fakePane();
    flashPaneSize(pane as unknown as Pane, 80, 24);
    await wait(160);
    // What a scrollbar appearing and vanishing does: one column less, then back
    flashPaneSize(pane as unknown as Pane, 79, 24);
    flashPaneSize(pane as unknown as Pane, 80, 24);
    await wait(160);
    expect(pane.overlay).toBeNull();
  });

  test("a burst of sizes shows only where it ends", async () => {
    const pane = fakePane();
    flashPaneSize(pane as unknown as Pane, 80, 24);
    await wait(160);
    for (const c of [82, 85, 90, 96]) flashPaneSize(pane as unknown as Pane, c, 24);
    await wait(160);
    expect(pane.overlay?.textContent).toBe("96 × 24");
  });

  test("a hidden pane shows nothing", async () => {
    const pane = fakePane();
    flashPaneSize(pane as unknown as Pane, 80, 24);
    await wait(160);
    pane.offsetParent = null as unknown as object;
    flashPaneSize(pane as unknown as Pane, 100, 24);
    await wait(160);
    expect(pane.overlay).toBeNull();
  });
});
