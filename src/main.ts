import "@xterm/xterm/css/xterm.css";
import { invoke } from "@tauri-apps/api/core";
import { sessions, activeSessionId, createSession, saveWorkspaceState } from "./session";
import { startShellInNewPane } from "./ptySession";
import { installShortcuts } from "./shortcuts";
import { renderTabBar } from "./tabs";
import { addPaneTab, restoreWorkspace, refitAll, installPaneKeybindings, installFileDrop } from "./panes";
import { installAttentionFocus } from "./attention";
import { initSettingsListeners, applySettingsToAll, applyUITheme, applyUIFont } from "./settings";
import { syncBackgroundImage, watchBackgroundImage } from "./backgroundImage";
import { loadPresetFiles } from "./presetFiles";
import { applyStartupSize, carryOverFromLocalStorage, rememberSizeOnResize } from "./windowSize";
import { installTooltips } from "./tooltip";
import { quietSizeFlash } from "./sizeReadout";
import { initBoard } from "./board";
import { onConfigFromOtherWindow, subscribeConfig } from "./configBus";
import { watchPresetFiles, watchProfiles, watchUserThemes } from "./themeWatch";
import { currentSettings, applyLoadedConfig, FIRST_RUN_FONT_SIZE, loadUserThemes } from "./themes";
import { loadUiState } from "./uiState";
import { loadPlugins, planKnown, reloadPluginsIfSettingsChanged, startPlugins } from "./pluginLoader";
import { PLAN_KNOWN_EVENT } from "./pluginPass";
import { syncAtStartup } from "./cloudSync";
import { startSpaceSync } from "./cloudSpace";
import { SPACE_ON } from "./spaceGate";
import { i18n } from "./i18n";
import { blockIfBetaExpired } from "./betaExpiry";
import { isLinux, isMac, isSettingsView } from "./platform";
import { installRoundedCorners } from "./roundedCorners";
import { initSettingsView } from "./settingsWindow";
import { listen } from "@tauri-apps/api/event";
import type { LanguageCode } from "./i18n";
import { mountWindowControls, mountDragPad, installTitlebarDrag, installSettingsHeaderDrag } from "./windowControls";
import { sweepLegacyPersistedBuffers } from "./terminalPersistence";
import { startGitPolling } from "./gitStatus";
import { NERD_SYMBOLS } from "./fontStack";
import { installDevLog } from "./devLog";

// Dev window warnings and exceptions go to the `bun tauri dev` terminal (`devLog.ts`; gone in release builds).
if (import.meta.env.DEV) installDevLog();

// ─── Initialization ───────────────────────────────────
window.addEventListener("DOMContentLoaded", async () => {
  // Sizes move several times during startup (opening terminals, refitting when fonts arrive, restoring the
  // start size) but the person did not change them, so do not show them in the pane (`sizeReadout.ts`).
  quietSizeFlash(2000);
  // Hover tooltips are drawn ourselves (plain `title` gives GTK's black box, `tooltip.ts`), in the settings
  // window too.
  installTooltips();
  // The settings window (`index.html?view=settings`) loads the same index.html but creates no
  // terminals, tabs, workspace restore or PTY: it draws the settings panel and returns here.
  if (isSettingsView()) {
    await initSettingsView();
    return;
  }

  i18n.applyTranslations(document);

  // Reclaim screen buffers older versions left in localStorage (on disk). Must run before the restore
  // path, or this launch would read the leftovers and then delete them.
  sweepLegacyPersistedBuffers();

  // Beta expiry (only builds with the `beta-expiry` feature). If expired, stop before creating terminals or
  // sessions. Release builds return enforced=false and pass through.
  if (await blockIfBetaExpired()) return;

  // Frameless, title bar and tab strip in one. CSS seam. mac also gets platform-mac (left aligned,
  // traffic-light style).
  document.documentElement.classList.add("platform-desktop");
  if (isMac()) document.documentElement.classList.add("platform-mac");
  if (isLinux()) installRoundedCorners(); // the page rounds the transparent window's corners (experimental)
  // Window control chips and an always-grabbable drag pad are for frameless Windows / Linux only. macOS uses
  // the native traffic lights (titleBarStyle=Transparent) and the native title bar drag, so no chips of our own.
  if (!isMac()) {
    mountWindowControls();
    mountDragPad();
  }
  // Dragging the bare tab bar and the settings header is wired on every OS (a helper on mac too).
  installTitlebarDrag();
  installSettingsHeaderDrag();

  const container = document.getElementById("terminal-container");
  if (!container) return;

  // -- Step 1: load settings from config.toml --
  // No persisted file yet = first run -> apply the initial font size later.
  let firstRun = false;
  try {
    firstRun = !(await invoke<boolean>("config_file_exists"));
    await loadUserThemes(); // user color schemes first (else the chosen one is reverted to the default)
    const config = await invoke<typeof currentSettings>("load_app_config");
    applyLoadedConfig(config);
  } catch (e) {
    console.warn("[main] Failed to load config from backend, using defaults:", e);
  }
  await loadUiState(); // board open state and width (`state.toml`, separate from the settings)

  // -- Step 1.5: on first run apply and persist the default font size, before font measuring and terminal creation
  //    (Steps 2.5 / 3). Later launches use the persisted setting, so this happens once.
  if (firstRun) {
    currentSettings.fontSize = FIRST_RUN_FONT_SIZE;
    try {
      await invoke("save_app_config", { config: currentSettings });
    } catch (e) {
      console.warn("[main] Failed to persist first-run device font size:", e);
    }
  }

  // -- Step 2: one-time migration localStorage -> config.toml --
  try {
    const legacy = localStorage.getItem("hsh-ios-settings");
    if (legacy) {
      const parsed = JSON.parse(legacy);
      applyLoadedConfig(parsed);
      await invoke("save_app_config", { config: currentSettings });
      localStorage.removeItem("hsh-ios-settings");
      console.info("[main] Migrated settings from localStorage to config.toml");
    }
  } catch (e) {
    console.warn("[main] localStorage migration skipped:", e);
  }

  // -- Step 2.5: load the bundled CJK font before creating terminals --
  // xterm measures the font at creation to build the WebGL glyph atlas. A webfont arriving later leaves the
  // atlas stuck on the fallback (SF Mono) and CJK width does not match the cells, so load it first
  // (a slow load does not block startup).
  // Nerd Font symbols are loaded first too: a font with `unicode-range` is not fetched until a character of
  // that range appears in the DOM (drawing on a canvas does not start it), and a glyph drawn before it
  // loaded stays blank in the atlas.
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load(`${currentSettings.fontSize}px "Sarasa Term J"`),
        document.fonts.load(`${currentSettings.fontSize}px "${NERD_SYMBOLS}"`, ""),
      ]).then(() => document.fonts.ready),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
  } catch (e) {
    console.warn("[main] Sarasa font preload failed; continuing with fallback", e);
  }

  // -- Step 2.6: decide whether there is a background image before creating terminals --
  // The canvas's transparency mode (allowTransparency in getTermOptions) depends on the image. It must be
  // known before restoreWorkspace creates terminals, or transparent ones are made without an image and
  // scrolling gets heavy on weak GPUs. A slow load does not block startup (failure = no image, opaque).
  // Read the live backdrop files first: ones with a picture (scenery) show it from the start.
  await loadPresetFiles().catch((e) => console.warn("[effects] could not read the files", e));
  await syncBackgroundImage(); // failures are caught inside and do not block

  // -- Step 3: restore the workspace (tabs + split tree) --
  try {
    const restored = await restoreWorkspace();
    if (!restored) {
      // First launch / nothing saved.
      const session = await createSession();
      addPaneTab(session);
      await startShellInNewPane(session, saveWorkspaceState, { kind: "first" });
    }
  } catch (e) {
    console.warn("Failed to restore workspace, falling back to new session:", e);
    const session = await createSession();
    addPaneTab(session);
    await startShellInNewPane(session, saveWorkspaceState, { kind: "first" });
  }

  renderTabBar();
  initSettingsListeners();
  startGitPolling(); // footer git: the active pane every 10 s while the window is in front (`gitStatus.ts`)
  applySettingsToAll();

  // Subscribe to setting changes made by other windows and apply them (settings live in a separate
  // window). Our own changes are already applied by the caller; Rust excludes us with emit_filter.
  // Changing the font does not move the window (cols x rows move instead), as in VS Code's terminal:
  // the person decides the window size, the font is the granularity inside it.
  onConfigFromOtherWindow(() => {
    applySettingsToAll();
    applyUITheme();
    applyUIFont();
    reloadPluginsIfSettingsChanged(); // reload plugins if their on / off changed
    void syncBackgroundImage(); // the photo was reselected, or the profile switched
  });
  void subscribeConfig();
  watchBackgroundImage(); // the chosen photo arrived later or was rewritten
  watchPresetFiles(); // presets in `.../effects/` (screen effects, live backdrops)
  watchUserThemes(); // repaint when files in `$ARGOTTY_SPACE/argotty/themes/` change
  watchProfiles({ reconcile: true }); // realign the look when the selected profile in `.../profiles/` changes
  // The settings' reload button (after `main.js` was rewritten): unload everything and load again.
  void listen("plugins-reload", () => void loadPlugins());
  // The settings window learned the plan (opened, bought, signed out): plugins come with the paid one.
  void listen<{ paid: boolean }>(PLAN_KNOWN_EVENT, (e) => planKnown(e.payload.paid));

  // The language is not in config (kept in localStorage, owned by i18n), so it arrives separately from the
  // settings window. setLanguage retranslates the DOM.
  void listen<LanguageCode>("language-changed", (e) => {
    i18n.setLanguage(e.payload);
    renderTabBar(); // pick up the tab strip's aria-labels etc. by redrawing
  });

  // The background image was restored in Step 2.6, before terminals were created (it fixes transparency).
  installShortcuts(); // standard terminal verbs; registered before the pane keybindings (capture order)
  installPaneKeybindings();
  installFileDrop(); // dropping a file inserts its path into that pane
  installAttentionFocus(); // when the window returns, clear the attention mark of the pane being viewed
  initBoard(); // the board (right sidebar, BOARD.md); reopens it if it was open when closed
  void startPlugins(); // enabled plugins (nothing by default)
  void syncAtStartup(); // cloud sync: only on a machine that logged in before; otherwise Firebase is not loaded
  if (SPACE_ON) void startSpaceSync(); // space: likewise only on a logged-in machine (not shipped in release builds yet, `spaceGate.ts`)

  // Rebuild each terminal's glyph atlas once the bundled webfont (Sarasa) has loaded. The WebGL renderer
  // builds its atlas before fonts load and would stay on the fallback (SF Mono); rebuild explicitly after
  // fonts.ready.
  document.fonts.ready.then(() => {
    for (const s of sessions.values()) {
      try {
        (s.terminal as unknown as { clearTextureAtlas?: () => void }).clearTextureAtlas?.();
        s.terminal.refresh(0, s.terminal.rows - 1);
      } catch (e) {
        console.warn("[font] atlas rebuild failed", e);
      }
    }
    refitAll();
  }).catch(() => {});

  // Apply the remembered window size at startup (after terminals are drawn, `state.toml`), carry over once
  // what older versions kept in localStorage, then remember every size change (`windowSize.ts`).
  // Start remembering only after restoring: earlier would record the default size at launch.
  window.setTimeout(() => {
    applyStartupSize()
      .then(carryOverFromLocalStorage)
      .catch(console.error)
      .finally(() => {
        // The grid shown in the settings comes from the selected pane's terminal (the number flashed in the
        // middle).
        const grid = (): { cols: number; rows: number } | null => {
          const t = sessions.get(activeSessionId)?.terminal;
          return t ? { cols: t.cols, rows: t.rows } : null;
        };
        rememberSizeOnResize(grid).catch(console.error);
      });
  }, 200);

  // ─── Handle Resize ────────────────────────────────
  // Refit a few times until the size settles (maximizing and tiling can report mid-animation values).
  const fitActiveSession = () => {
    requestAnimationFrame(() => {
      refitAll();
      requestAnimationFrame(refitAll);
    });
    for (const delay of [80, 180, 360, 720]) {
      window.setTimeout(refitAll, delay);
    }
  };

  // -- Give focus back to the terminal when the window comes to the front --
  // Not while the settings sheet is open (it would steal focus from its inputs).
  const refocusTerminal = () => {
    if (isSettingsView() || !document.querySelector("#settings-overlay.hidden")) return;
    // If the person was reading the board (moved there with ⌘⇧G), switching windows keeps them there.
    if (document.getElementById("board")?.contains(document.activeElement)) return;
    sessions.get(activeSessionId)?.terminal.focus();
  };
  window.addEventListener("focus", refocusTerminal);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refocusTerminal();
  });
  // For a cold start that misses it. Once is not enough: when the WebView can take real focus varies with
  // load weight.
  for (const delay of [0, 120, 400]) window.setTimeout(refocusTerminal, delay);

  // -- Horizontal scroll guard --
  // `overflow:hidden` does not stop programmatic scrolling: WebKit moves `scrollLeft` to reveal the focused
  // element or caret (e.g. an IME preview wider than the terminal). `scrollTop` is left alone (the vertical
  // scroll of `.xterm-viewport` is legitimate). Capture, because `scroll` does not bubble.
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      if (!el.matches("#terminal-container, .pane-body")) return;
      if (el.scrollLeft !== 0) el.scrollLeft = 0;
    },
    true,
  );

  window.addEventListener("resize", fitActiveSession);

  const terminalResizeObserver = new ResizeObserver(fitActiveSession);
  terminalResizeObserver.observe(container);
});
