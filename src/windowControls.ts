// windowControls.ts: the app's own window buttons (close / minimize / maximize) on the frameless desktop window.
// With decorations:false the OS's native buttons are gone, so a minimal set is drawn here.
// Placement is per platform: left on macOS (the traffic light convention), right on Windows and Linux.
// The window operations are kept in this file.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { isMac } from "./platform";
import { i18n } from "./i18n";

type ControlKind = "minimize" | "maximize" | "close";

// The maximize button is kept so its icon can switch between maximize (□) and restore (❐).
let maximizeBtn: HTMLButtonElement | null = null;

// SVG rather than characters (─ □ ❐ ✕): characters differ in weight and size from font to font. As in browser
// and GNOME windows, the drawing is small and thin (10px square, 1px strokes) while the hit area (30px .win-btn)
// stays wide. `currentColor` lets CSS set the colour (hover, theme).
// All are static literals (no input), so innerHTML is safe.
const ICON = (body: string) =>
  `<svg viewBox="0 0 10 10" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">${body}</svg>`;
const GLYPH = {
  minimize: ICON(`<path d="M0 5.5h10" shape-rendering="crispEdges"/>`),
  maximize: ICON(`<rect x="0.5" y="0.5" width="9" height="9" shape-rendering="crispEdges"/>`),
  restore: ICON(`<rect x="0.5" y="2.5" width="7" height="7" shape-rendering="crispEdges"/><path d="M2.5 2.5V0.5h7v7h-2" shape-rendering="crispEdges"/>`),
  close: ICON(`<path d="M0.5 0.5l9 9M9.5 0.5l-9 9" stroke-linecap="round"/>`),
} as const;

function makeBtn(kind: ControlKind, label: string, glyph: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `win-btn win-${kind}`;
  btn.innerHTML = glyph;
  btn.title = label;
  btn.setAttribute("aria-label", label);
  // The buttons are explicitly not drag targets even though the parent has data-tauri-drag-region (Tauri starts a
  // drag only when the element with the attribute is the mousedown target, so children are non-draggable
  // anyway; as a precaution they do not get the attribute).
  btn.addEventListener("pointerdown", (e) => {
    // As with tabs, suppress drag start and focus movement so the click is reliably received.
    e.preventDefault();
    e.stopPropagation();
  });
  return btn;
}

/** Creates the window buttons for `#tab-bar`.
 *  The tab bar's backdrop-filter creates its own stacking context, so a child stays below the settings overlay
 *  (z-index 100) whatever its z-index. The buttons therefore live not inside the tab bar but in a fixed layer
 *  of their own directly under body (#window-controls-layer, z-index 300), in front of any overlay.
 *  Called once. */
export function mountWindowControls(): void {
  if (document.getElementById("window-controls-layer")) return; // idempotent
  const layer = document.createElement("div");
  layer.id = "window-controls-layer";
  layer.className = isMac() ? "wc-mac" : "wc-pc";
  layer.appendChild(buildControlsGroup());
  document.body.appendChild(layer);
}

/** A drag-only handle fixed where it is always on screen (the window's top left, the fixed point of resizing).
 *  Even if the window grows off screen it can be grabbed here to pull it back.
 *  z-index 300 puts it in front of the settings overlay, so the window can be moved with settings open.
 *  Called once (idempotent). Separate from the buttons (#window-controls-layer). */
export function mountDragPad(): void {
  if (document.getElementById("titlebar-drag-pad")) return; // idempotent
  const win = getCurrentWindow();
  // macOS only. On other platforms reserving 120px at the left only showed as blank space, as if the tabs
  // had not been moved over. Three other ways to grab the window remain (`installTitlebarDrag`,
  // `data-tauri-drag-region`, `installSettingsHeaderDrag`).
  // What is lost is the guarantee of being able to grab the top left even when tabs overflow.
  if (!isMac()) return;
  const pad = document.createElement("div");
  pad.id = "titlebar-drag-pad";
  // On mac the buttons are at the top left, so this goes to their right (CSS shifts `left`).
  pad.className = "wc-mac";
  pad.title = i18n.t("window.drag_hint");
  pad.setAttribute("aria-hidden", "true");
  // Blends into the title bar's natural margin (no grip). The cursor changing to grab on hover is the only
  // affordance.
  pad.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    void win.startDragging();
  });
  pad.addEventListener("dblclick", () => {
    void win.toggleMaximize().then(syncMaximizeGlyph);
  });
  document.body.appendChild(pad);
}

function buildControlsGroup(): HTMLDivElement {
  const win = getCurrentWindow();

  const group = document.createElement("div");
  group.className = "window-controls";

  const minBtn = makeBtn("minimize", "Minimize", GLYPH.minimize);
  minBtn.addEventListener("click", () => {
    void win.minimize();
  });

  maximizeBtn = makeBtn("maximize", "Maximize", GLYPH.maximize);
  maximizeBtn.addEventListener("click", () => {
    void win.toggleMaximize().then(syncMaximizeGlyph);
  });

  const closeBtn = makeBtn("close", "Close", GLYPH.close);
  closeBtn.addEventListener("click", () => {
    void win.close();
  });

  // macOS order from the left: close, minimize, maximize. Windows and Linux from the right: minimize,
  // maximize, close.
  if (isMac()) {
    group.append(closeBtn, minBtn, maximizeBtn);
  } else {
    group.append(minBtn, maximizeBtn, closeBtn);
  }

  // Keep □ / ❐ in step with the maximized state. Mounting happens once, so the listener is added once.
  void syncMaximizeGlyph();
  void win.onResized(() => {
    void syncMaximizeGlyph();
  });

  return group;
}

/** Makes the settings panel header a window drag handle.
 *  While settings are open the backdrop covers the tab bar, so this gives a way to move the window by the panel
 *  header. The existing handle bar is the visual cue.
 *  `#settings-sheet` is static in index.html, so attaching once is enough. */
export function installSettingsHeaderDrag(): void {
  // The settings header and the headers of the subpages over it (About / Credits): while a subpage is open the
  // settings header is hidden, so without these the window could not be moved.
  const headers = document.querySelectorAll<HTMLElement>(
    "#settings-sheet .sheet-header, #about-overlay .sheet-header, #licenses-overlay .sheet-header",
  );
  for (const header of headers) {
    if (header.dataset.dragInstalled === "1") continue;
    header.dataset.dragInstalled = "1";
    header.addEventListener("mousedown", (e) => {
      // Drag only on a left click outside interactive parts such as the close button.
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      void getCurrentWindow().startDragging();
    });
    header.addEventListener("dblclick", (e) => {
      if ((e.target as HTMLElement).closest("button")) return;
      void getCurrentWindow().toggleMaximize().then(syncMaximizeGlyph);
    });
  }
}

/** Explicitly wires window dragging and double-click maximize on the bare area of `#tab-bar` (not tabs or
 *  buttons): a reliable fallback where the `data-tauri-drag-region` attribute does not work.
 *  The element is permanent (renderTabBar only replaces innerHTML), so attaching once is enough. */
export function installTitlebarDrag(): void {
  const bar = document.getElementById("tab-bar");
  if (!bar || bar.dataset.dragInstalled === "1") return;
  bar.dataset.dragInstalled = "1";
  bar.addEventListener("mousedown", (e) => {
    // Grab the window only on a left click on the bare tab bar (not a child tab or button).
    if (e.button !== 0 || e.target !== bar) return;
    void getCurrentWindow().startDragging();
  });
  bar.addEventListener("dblclick", (e) => {
    if (e.target !== bar) return;
    void getCurrentWindow().toggleMaximize().then(syncMaximizeGlyph);
  });
}

async function syncMaximizeGlyph(): Promise<void> {
  if (!maximizeBtn) return;
  try {
    const maximized = await getCurrentWindow().isMaximized();
    maximizeBtn.innerHTML = maximized ? GLYPH.restore : GLYPH.maximize;
    maximizeBtn.title = maximized ? "Restore" : "Maximize";
  } catch {
    // If the query fails, leave the glyph as it is (not fatal).
  }
}
