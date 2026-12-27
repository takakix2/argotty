// roundedCorners.ts: rounds the window corners on Linux (experimental).
//
// Ghostty uses GTK4 + libadwaita, which draws the window border, shadow and corners. Argotty is GTK3 +
// WebKitGTK and removes the frame on Linux (`lib.rs`), so it would be square.
// The window is made transparent (`transparent` in `tauri.linux.conf.json`) and the page clips the
// corners (`.platform-linux` in `styles.css`). No corners when maximized or fullscreen (they touch the
// screen edges).

import { getCurrentWindow } from "@tauri-apps/api/window";

export function installRoundedCorners(): void {
  const root = document.documentElement;
  root.classList.add("platform-linux");
  const win = getCurrentWindow();
  const update = async () => {
    const square = (await win.isMaximized()) || (await win.isFullscreen());
    root.classList.toggle("window-square", square);
  };
  void update();
  void win.onResized(() => void update());
}
