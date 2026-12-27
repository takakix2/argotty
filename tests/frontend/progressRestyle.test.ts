import { describe, expect, test } from "bun:test";
import { restyleProgressBars } from "../../src/progress";
import { currentSettings } from "../../src/themes";

// Changing the shape or colour while a progress line is showing made it look as if it had vanished, because
// the line kept the old shape until the next report. A settings change is applied to visible lines at once.
describe("restyleProgressBars", () => {
  const fakeRoot = (bars: { dataset: Record<string, string> }[]) =>
    ({ querySelectorAll: (sel: string) => (sel === ".pane-progress" ? bars : []) }) as unknown as ParentNode;

  test("a bar on screen takes the current style and colour", () => {
    const bars = [{ dataset: { style: "ghostty", color: "blue" } }, { dataset: { style: "ghostty", color: "blue" } }];
    const saved = { style: currentSettings.progressStyle, color: currentSettings.progressColor };
    try {
      currentSettings.progressStyle = "material";
      currentSettings.progressColor = "red";
      restyleProgressBars(fakeRoot(bars));
      for (const b of bars) expect(b.dataset).toEqual({ style: "material", color: "red" });
    } finally {
      currentSettings.progressStyle = saved.style;
      currentSettings.progressColor = saved.color;
    }
  });

  test("an unknown value falls back like a fresh bar does", () => {
    const bars = [{ dataset: { style: "bar", color: "red" } }];
    const saved = { style: currentSettings.progressStyle, color: currentSettings.progressColor };
    try {
      (currentSettings as { progressStyle: unknown }).progressStyle = "nope";
      (currentSettings as { progressColor: unknown }).progressColor = 42;
      restyleProgressBars(fakeRoot(bars));
      expect(bars[0].dataset).toEqual({ style: "ghostty", color: "blue" });
    } finally {
      currentSettings.progressStyle = saved.style;
      currentSettings.progressColor = saved.color;
    }
  });
});
