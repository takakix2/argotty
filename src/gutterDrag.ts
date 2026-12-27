// gutterDrag.ts — dragging the split boundary changes the share. Refitting the terminals is passed in.

import { saveWorkspaceState } from "./session";
import { applySplitFrac, type SplitNode } from "./paneTree";

// ─── Resize by dragging the gutter ────────────────────
/** `refit` refits the terminal sizes (`refitAll` in `panes.ts`). */
export function installGutterDrag(split: SplitNode, refit: () => void): void {
  const g = split.gutter;
  g.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { g.setPointerCapture(e.pointerId); } catch { /* window listeners still follow without capture */ }

    // Pin the resize cursor on body during the drag (kept outside the gutter) and suppress selection.
    document.body.style.cursor = split.dir === "row" ? "col-resize" : "row-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      const rect = split.el.getBoundingClientRect();
      const f =
        split.dir === "row"
          ? (ev.clientX - rect.left) / rect.width
          : (ev.clientY - rect.top) / rect.height;
      split.frac = f;
      applySplitFrac(split);
      refit();
    };
    // Clean up on both up and cancel (missing cancel would leave the cursor).
    const cleanup = (ev: PointerEvent) => {
      try { g.releasePointerCapture(ev.pointerId); } catch { /* already released */ }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      requestAnimationFrame(refit);
      saveWorkspaceState(); // persist frac after resizing (kept on restore)
    };
    // Listen on window, not only the gutter: nothing is lost if capture drops or the element disappears.
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  });
}
