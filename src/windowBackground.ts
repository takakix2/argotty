// windowBackground.ts: the colour of a new window until its content is drawn.
//
// Without one WebKit shows white. The main window gets its colour from `tauri.conf.json` and from
// `apply_webview_background` in Rust, so windows created from JavaScript pass it themselves. It must match
// what the content paints first: the settings window starts with `--bg-sheet`, not `--bg-app`.
//
// Creating the window hidden and showing it later is not an option: on Wayland GNOME the close button then
// makes it reappear.
//
// `tests/frontend/windowBackground.test.ts` checks these against the CSS and `config.rs`.

/** The surface the window content paints first. */
export type WindowSurface = "app" | "sheet";

const COLORS: Record<WindowSurface, { dark: string; light: string }> = {
  // --bg-app
  app: { dark: "#0A0A0B", light: "#f8fafc" },
  // --bg-sheet-rgb (settings panel)
  sheet: { dark: "#161920", light: "#ffffff" },
};

/** Picks the background color from the UI theme. `system` is light only when the OS is (same default as Rust). */
export function webviewBackground(
  surface: WindowSurface,
  uiTheme: string | undefined,
  osPrefersLight: boolean,
): string {
  const { dark, light } = COLORS[surface];
  switch (uiTheme) {
    case "light":
      return light;
    case "system":
      return osPrefersLight ? light : dark;
    default:
      // "dark", unset and unknown values use the default theme (dark), like `|| "dark"` in `applyUITheme`.
      return dark;
  }
}
