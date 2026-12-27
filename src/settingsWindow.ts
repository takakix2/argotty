// settingsWindow.ts: the settings in a separate window.
//
// Why a separate window: a sheet covering the terminal hides the result while you change it, and
// colors and background images are exactly what you want to adjust while looking. Other terminals
// use a `Cmd+,` / `Ctrl+,` window too.
//
// The settings UI never touches terminals; it only publishes the config with `commitConfig()` /
// `previewConfig()`, and each window subscribes with `subscribeConfig()` and applies it to itself.
// So the settings UI works in a window with no terminal.
//
// The background image travels in the config (`backgroundImage`, a file name). The language does
// not (it is in localStorage, i18n), so `language-changed` is emitted between webviews.

import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";
import { currentSettings, applyLoadedConfig, loadUserThemes } from "./themes";
import { i18n } from "./i18n";
import { isLinux, isMac } from "./platform";
import { installRoundedCorners } from "./roundedCorners";
import { onConfigFromOtherWindow, subscribeConfig } from "./configBus";
import { watchPresetFiles, watchProfiles, watchUserThemes } from "./themeWatch";
import { refreshProfiles } from "./profilePage";
import { initSettingsListeners, mountSettingsPanel, syncSettingsPanel, applyUITheme, applyUIFont, showSettingsCategory } from "./settings";
import { webviewBackground } from "./windowBackground";
import { installSettingsHeaderDrag, mountWindowControls } from "./windowControls";

/** The settings window label. capabilities/default.json must list the same label in `windows`
 *  (an unlisted window has no core permissions and can call nothing). */
export const SETTINGS_WINDOW_LABEL = "settings";

/** Tells the open settings window which page to show (`showSettingsCategory`). */
const SHOW_CATEGORY_EVENT = "settings-show-category";

/** Opens the settings window (or brings it to the front). With `cat`, shows that page (else keeps the last one). */
export async function openSettingsWindow(cat?: string): Promise<void> {
  const existing = await WebviewWindow.getByLabel(SETTINGS_WINDOW_LABEL);
  if (existing) {
    if (cat) await emitTo(SETTINGS_WINDOW_LABEL, SHOW_CATEGORY_EVENT, cat);
    // Always call `show()`: the window is created hidden and shows itself once built. One whose
    // setup stopped before that stays invisible, `setFocus` does nothing on it, and the button
    // would appear dead from then on.
    await existing.show();
    await existing.setFocus();
    return;
  }

  const win = new WebviewWindow(SETTINGS_WINDOW_LABEL, {
    url: cat ? `index.html?view=settings&cat=${encodeURIComponent(cat)}` : "index.html?view=settings",
    title: i18n.t("settings.title"),
    width: 760,
    height: 600,
    // 620 is above the CSS breakpoint (601px). Below it the panel drops to the stacked narrow
    // layout without the left nav, so this is the minimum that keeps the nav.
    minWidth: 620,
    minHeight: 400,
    resizable: true,
    // Same frame as the main window (frameless with our own chips except on macOS). A native
    // frame shown immediately gives an empty, then black, frame while the content renders; and a
    // native frame created hidden could not be closed with the title bar's X on Wayland GNOME
    // (the window vanished and reappeared). On macOS only the native traffic lights are kept and
    // the page draws the title bar (Overlay), so it follows the color scheme.
    decorations: isMac(),
    titleBarStyle: "overlay",
    hiddenTitle: true,
    // Shown only once rendered (`revealSettingsWindow` in `initSettingsView`).
    visible: false,
    // A background matching the settings panel until the content renders (otherwise WebKit's
    // white shows; windowBackground.ts). Linux uses a transparent window for rounded corners
    // (like the main window, `roundedCorners.ts`), since a fill would show outside the corners.
    // No white flash there because the window is shown only once rendered.
    transparent: isLinux(),
    backgroundColor: isLinux()
      ? "#00000000"
      : webviewBackground(
          "sheet",
          currentSettings.uiTheme,
          window.matchMedia("(prefers-color-scheme: light)").matches,
        ),
  });

  win.once("tauri://error", (e) => {
    console.error("[settingsWindow] failed to create settings window:", e);
  });
}

/** Builds the settings window's content. No terminal, tab, workspace restore or PTY is created
 *  (main.ts branches here early in this window, which loads the same index.html). */
export async function initSettingsView(): Promise<void> {
  // The window is created hidden. Show it both at the end (finally) and on timeout, so it never
  // stays invisible wherever the setup stops.
  const fallback = setTimeout(() => void revealSettingsWindow(), REVEAL_FALLBACK_MS);
  try {
    await buildSettingsView();
  } finally {
    clearTimeout(fallback);
    void revealSettingsWindow();
  }
}

/** If building takes longer than this, show the window without waiting. */
const REVEAL_FALLBACK_MS = 2000;

let revealed = false;

/** Shows the settings window and brings it forward (no-op after the first time). */
async function revealSettingsWindow(): Promise<void> {
  if (revealed) return;
  revealed = true;
  const win = getCurrentWindow();
  try {
    await win.show();
    // On Linux (GNOME Wayland), asking for focus here produces a "... is ready" notification
    // instead. A new window comes to the front without asking.
    if (!isLinux()) await win.setFocus();
  } catch (e) {
    console.error("[settingsWindow] failed to show settings window:", e);
  }
}

async function buildSettingsView(): Promise<void> {
  const root = document.documentElement;
  root.classList.add("platform-desktop", "view-settings");
  if (isMac()) root.classList.add("platform-mac");
  if (isLinux()) installRoundedCorners(); // same rounded corners as the main window (`openSettingsWindow` creates the transparent window)

  i18n.applyTranslations(document);

  // The settings sheet header doubles as the title bar (settings-window section of `styles.css`), so
  // dragging is ours on every OS. Close/minimize/maximize: traffic lights on macOS, else as in the main window.
  installSettingsHeaderDrag();
  if (!isMac()) mountWindowControls();

  // config.toml is the source of truth; load it, then fill the form.
  try {
    await loadUserThemes(); // user themes first, or a selected one is reset to the default
    const config = await invoke<typeof currentSettings>("load_app_config");
    applyLoadedConfig(config);
  } catch (e) {
    console.warn("[settingsWindow] failed to load config, using defaults:", e);
  }

  applyUITheme();
  applyUIFont();
  initSettingsListeners();
  mountSettingsPanel();
  void listen<string>(SHOW_CATEGORY_EVENT, (e) => showSettingsCategory(e.payload));   // another window asks for a page

  // Follow changes made by the main (or any other) window. There are no terminals here, so only
  // sync the form and the UI theme/font rather than applySettingsToAll.
  onConfigFromOtherWindow(() => {
    applyUITheme();
    applyUIFont();
    syncSettingsPanel();
  });
  void subscribeConfig();
  watchPresetFiles(); // presets in `…/effects/` (screen effects, live backgrounds)
  watchUserThemes(); // repaint (and update choices) when files in `$ARGOTTY_SPACE/argotty/themes/` change
  watchProfiles({ reconcile: false, onList: refreshProfiles }); // list arriving profiles (the main window does the reconciling)
}
