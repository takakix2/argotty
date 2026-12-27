/** macOS. Decides the keymap (Cmd-based) and window conventions (traffic lights). */
export function isMac(): boolean {
  return /Mac/.test(navigator.userAgent);
}

/** Windows (WebView2). Picks the path quoting style when a pane's shell is unknown (`fileDrop.ts`). */
export function isWindows(): boolean {
  return /Windows/.test(navigator.userAgent);
}

/** Linux (WebKitGTK). Used to decide whether the page rounds the window corners (`roundedCorners.ts`). */
export function isLinux(): boolean {
  return /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
}

/** Whether this webview is the settings window (settings in a separate window, `index.html?view=settings`). */
export function isSettingsView(): boolean {
  return new URLSearchParams(location.search).get("view") === "settings";
}
