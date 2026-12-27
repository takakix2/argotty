import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { currentSettings, effectiveTheme, resolvedFontFamily, FIRST_RUN_FONT_SIZE, UI_FONT_SIZE_MIN, UI_FONT_SIZE_MAX, isTerminalTransparent, minimumContrast, transparentBackground, THEMES, uiShade, schemeChromeReadable, mixRgbTriple } from "./themes";
import { boardColors, boardEffectivePx } from "./boardFont";
import { FONT_CHOICES, SARASA, fontLabel, terminalFontStack } from "./fontStack";
import { lineHeightOf, scrollbackOf } from "./termMetrics";
import { progressColorOf, progressStyleOf } from "./progressRules";
import { restyleProgressBars } from "./progress";
import { applyFooterGitSetting } from "./gitStatus";
import { USER_THEME_PREFIX } from "./userThemes";
import { sessions, activeSessionId } from "./session";
import { i18n, LanguageCode } from "./i18n";
import { radioRow } from "./effectPage";
import { isMac, isSettingsView } from "./platform";
import { initProfilePage } from "./profilePage";
import { activeEffect, applyEffect } from "./effectRules";
import { syncEffectPage } from "./effectPage";
import { applyBackdrop } from "./backdrop";
import { chosenBackdrop } from "./backdropRules";
import { initPluginPage } from "./pluginPage";
import { createColorPicker, type ColorPicker } from "./colorPicker";
import { commitConfig, previewConfig } from "./configBus";
import { onStartupSizeChanged, resetStartupSize, savedStartupSize, sizeLabel, type StartupSize } from "./windowSize";
import { initLicenses } from "./licenses";
import { initAbout, installDiagCopy } from "./aboutPanel";
import { initUpdate } from "./updateRow";
import { populateShortcutKeys } from "./shortcutsHelp";
import { populateCwdHelp } from "./cwdHelp";
import { downscaleDataUrl, syncBackgroundImage } from "./backgroundImage";

/** The background colour picker (kept because the current value is poured in each time the panel opens). */
let bgColorPicker: ColorPicker | null = null;

// ─── UI Theme ─────────────────────────────────────────

/**
 * Decides light or dark (`data-theme`) from the background colour of the colour scheme.
 * The settings window, context menu and board are also painted with the scheme's own colours
 * (`data-scheme-chrome`: `styles.css` mixes the UI colours from `--term-bg` / `--term-fg`). Only schemes whose
 * text and background lack contrast fall back to the light and dark gray sets.
 *
 * `uiTheme` is no longer chosen by the user; the light/dark result is written there. Rust uses it for the window's
 * underlying colour (`config::apply_webview_background`), so the key stays.
 */
export function applyUITheme(): void {
  const shade = uiShade();
  currentSettings.uiTheme = shade;
  const root = document.documentElement;
  root.setAttribute("data-theme", shade);
  // Set the scheme colours in both windows (`applySettingsToAll` also sets them in the main window; same values).
  const t = effectiveTheme();
  const bg = t.terminal.background || t.bg;
  const { fg, accent } = boardColors(t.terminal);
  root.style.setProperty("--term-bg", t.bg);
  root.style.setProperty("--term-fg", fg);
  root.style.setProperty("--term-accent", accent);
  const readable = schemeChromeReadable(fg, bg);
  root.toggleAttribute("data-scheme-chrome", readable);
  // Both the translucent and opaque sheet backgrounds derive from `--bg-sheet-rgb` (`styles.css`); CSS cannot
  // mix this one (an rgb triple).
  const sheet = readable ? mixRgbTriple(fg, bg, 0.04) : null;
  if (sheet) root.style.setProperty("--bg-sheet-rgb", sheet);
  else root.style.removeProperty("--bg-sheet-rgb");
}

/** Applies the UI chrome font (--ui-font-family / --ui-font-size) to :root.
 *  The size is clamped to 12–16 so fixed-pixel chrome (36px tab bar, 11rem selects) does not break, even if
 *  config.toml is edited by hand to 32. */
export function applyUIFont(): void {
  const root = document.documentElement;
  const fam = currentSettings.uiFontFamily;
  if (fam) root.style.setProperty("--ui-font-family", terminalFontStack(fam)); // the chosen font first; Japanese falls back to Sarasa
  const size = Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(currentSettings.uiFontSize)));
  root.style.setProperty("--ui-font-size", `${size}px`);
  // Board size: the board's own value, else the terminal's font size.
  root.style.setProperty("--board-font-size", `${boardEffectivePx(currentSettings.boardFontSize, currentSettings.fontSize)}px`);
}

// ─── Save Settings (→ config.toml via Rust) ────────────────
// Saving goes through configBus (persist and tell other windows). This window applies its own change
// synchronously in the caller (applySettingsToAll and the like). See the configBus doc.
function saveSettings(): void {
  commitConfig();
}

// Zoom range of the terminal font size (separate from the UI chrome's UI_FONT_SIZE_*).
const TERM_FONT_MIN = 8;
const TERM_FONT_MAX = 40;

/** Zooms the terminal font size: delta = ±1, or "reset" for the default. Applies, saves and syncs the panel.
 *  Called by Ctrl/Cmd + +/-/0 (shortcuts.ts). */
export function adjustFontSize(delta: number | "reset"): void {
  const next = delta === "reset" ? FIRST_RUN_FONT_SIZE : currentSettings.fontSize + delta;
  const clamped = Math.min(TERM_FONT_MAX, Math.max(TERM_FONT_MIN, next));
  if (clamped === currentSettings.fontSize) return;
  currentSettings.fontSize = clamped;
  applySettingsToAll(); // apply to each terminal and fit
  saveSettings();
  // Also sync the slider if the settings panel is open.
  const input = document.getElementById("setting-font-size") as HTMLInputElement | null;
  const label = document.getElementById("font-size-value");
  if (input) input.value = String(clamped);
  if (label) label.textContent = String(clamped);
}

// ─── Apply Settings to All Terminals ──────────────────
export function applySettingsToAll(): void {
  // The settings window has no terminal. The rest applies to the terminal and its surroundings (body colour,
  // --term-bg, pane-status), so here only the UI chrome is updated: otherwise the settings window's body would be
  // painted in the terminal colour (it follows the UI theme). This way the apply functions of the bindings
  // (bindSelect and the like) stay the same in both windows.
  if (isSettingsView()) {
    applyUITheme();
    applyUIFont();
    return;
  }

  // The effective theme including the background override (backgroundColor). Everything below (body, --term-bg,
  // terminal canvas, footer) reads it, so the override takes effect everywhere from one place.
  const themeData = effectiveTheme();
  document.body.style.backgroundColor = themeData.bg;

  // Drive the backdrop layer (#terminal-backdrop). --term-bg is the theme background (the backdrop without an
  // image).
  // --term-bg-image is managed by the image layer (applyBackgroundImage), so it is not touched here.
  const root = document.documentElement;
  root.style.setProperty("--term-bg", themeData.bg);
  // The board continues the terminal surface (`#board` in styles.css): pass it text and marker colours from
  // the scheme.
  const { fg, accent } = boardColors(themeData.terminal);
  root.style.setProperty("--term-fg", fg);
  root.style.setProperty("--term-accent", accent);
  // "Match the scheme" for the progress line is the scheme's ANSI blue (cursor colours are often gray and
  // hard to see).
  root.style.setProperty("--term-blue", themeData.terminal.blue || "#3b82f6");
  root.style.setProperty("--term-bg-dim", String(currentSettings.backgroundDim));
  root.style.setProperty("--term-bg-blur", `${currentSettings.backgroundBlur}px`);
  restyleProgressBars(); // visible lines take the current shape and colour (changes from the settings window come this way too)
  applyEffect(activeEffect(currentSettings)); // screen effect (scanlines or colour over the terminal)
  applyBackdrop(chosenBackdrop(currentSettings)); // live background (nothing in the settings window)
  applyFooterGitSetting(); // footer git on/off (changes from the settings window come this way too)

  for (const [sid, session] of sessions) {
    session.terminal.options.fontSize = currentSettings.fontSize;
    session.terminal.options.fontFamily = resolvedFontFamily();
    session.terminal.options.lineHeight = lineHeightOf(currentSettings.lineHeight);
    session.terminal.options.scrollback = scrollbackOf(currentSettings.scrollback);
    session.terminal.options.cursorStyle = currentSettings.cursorStyle;
    session.terminal.options.cursorBlink = currentSettings.cursorBlink;
    // The active pane shows its cursor as "outline" even without focus; inactive ones use "none". Same policy as
    // focusLeaf, so that applying settings does not erase the active side's "outline".
    session.terminal.options.cursorInactiveStyle = sid === activeSessionId ? "outline" : "none";
    // Transparent if something is behind (image or motion), else opaque (theme background), which is lighter
    // on the GPU.
    session.terminal.options.theme = isTerminalTransparent()
      ? { ...themeData.terminal, background: transparentBackground() }
      : { ...themeData.terminal };
    session.terminal.options.minimumContrastRatio = minimumContrast();
    session.fitAddon.fit();
  }

  // The status footer sits directly under the terminal as that terminal's status line, so it follows the colour
  // scheme rather than the chrome's uiTheme (otherwise a light scheme gets a dark bar under a white terminal),
  // as tmux and vim status lines match the terminal.
  const paneStatus = document.getElementById("pane-status");
  if (paneStatus) {
    // The raw terminal colour would blend into the terminal, so a thin neutral gray offsets it slightly
    // (darker on light, lighter on dark), giving a visible boundary in both.
    const termBg = themeData.terminal.background ?? "";
    paneStatus.style.background = termBg
      ? `linear-gradient(rgba(128,128,128,0.12), rgba(128,128,128,0.12)), ${termBg}`
      : "";
    paneStatus.style.color = themeData.terminal.foreground ?? "";
  }

  applyUITheme();
  applyUIFont();

}

/** General → "Window size at startup". The value is the window's px (`windowSize.ts`). */
function initStartupSize(): void {
  const value = document.getElementById("startup-size-value");
  const show = (s: StartupSize | null): void => {
    if (!value) return;
    // Passing values to `t` interpolates per language; only the format is taken here and sizeLabel fills it
    // (handling old values without character counts).
    value.textContent = s ? sizeLabel(s, i18n.t("settings.general.startup_size_grid")) : i18n.t("settings.general.startup_size_default");
  };
  void savedStartupSize().then(show);
  // The main window remembers it (on every resize); receive the value by event and show it again (SIZE_EVENT
  // in `windowSize.ts`).
  onStartupSizeChanged((s) => show(s));
  document.getElementById("btn-startup-size-reset")?.addEventListener("click", () => {
    void resetStartupSize().then(() => show(null));
  });
}

// ─── Settings Panel ───────────────────────────────────

/** Shows the panel and pours the current values into the form. Opening and closing windows is the caller's job. */
export function mountSettingsPanel(): void {
  const overlay = document.getElementById("settings-overlay");
  if (!overlay) return;
  overlay.classList.remove("hidden");
  overlay.setAttribute("aria-hidden", "false");
  syncSettingsUI();
  applySettingsCategory();
}

/** Reflects changes made by other windows into the form (the settings window subscribes and calls it). */
export function syncSettingsPanel(): void {
  syncSettingsUI();
}

export function toggleSettings(open: boolean): void {
  // In the settings window the panel is the window's whole content, so there is no hidden state:
  // "close" closes the window (hiding the overlay would leave an empty window).
  if (isSettingsView()) {
    if (!open) getCurrentWindow().close().catch(console.error);
    return;
  }

  const overlay = document.getElementById("settings-overlay");
  if (!overlay) return;

  if (open) {
    const current = sessions.get(activeSessionId);
    if (current) current.terminal.blur();
    mountSettingsPanel();
  } else {
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
    // Give focus back to the terminal when settings close.
    const current = sessions.get(activeSessionId);
    if (current) current.terminal.focus();
  }
}

// ─── Settings categories (desktop left navigation) ──────
let settingsCat = initialCategory();

/** The page named in the URL when opening the settings window (`?view=settings&cat=account`,
 *  `openSettingsWindow`). */
function initialCategory(): string {
  return new URLSearchParams(location.search).get("cat") ?? "general";
}

/** Switches the page (from outside: "Sign in" on the space tab → Account). Unknown or hidden names give General.
 *  In a narrow window (all sections stacked) it scrolls to the page. */
export function showSettingsCategory(cat: string): void {
  const nav = document.querySelector<HTMLElement>(`.settings-nav-item[data-cat="${CSS.escape(cat)}"]`);
  settingsCat = nav && !nav.hidden ? cat : "general";
  applySettingsCategory();
  if (!WIDE.matches) document.querySelector(`.settings-section[data-cat="${CSS.escape(settingsCat)}"]`)?.scrollIntoView({ block: "start" });
}

/** The width breakpoint (same as `@media (min-width: 601px)` in the CSS). */
const WIDE = window.matchMedia("(min-width: 601px)");
let wideWatched = false;

/** With enough width only the selected category's section is shown; a narrow window shows all, scrolling.
 *  Re-evaluated when the width crosses the breakpoint: a window that opens still narrow (600px or less) would
 *  otherwise widen with every section shown, contradicting the left navigation. */
function applySettingsCategory(): void {
  if (!wideWatched) {
    wideWatched = true;
    WIDE.addEventListener("change", applySettingsCategory);
  }
  const desktop = WIDE.matches;
  const sections = document.querySelectorAll<HTMLElement>(".settings-section[data-cat]");
  sections.forEach((s) => {
    s.style.display = desktop && s.dataset.cat !== settingsCat ? "none" : "";
  });
  document.querySelectorAll<HTMLElement>(".settings-nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.cat === settingsCat);
  });
}

/** The list of background photos ("None" plus the folder's files). The chosen name stays even if absent from
 *  this computer. */
async function fillBackgroundList(): Promise<void> {
  const list = document.getElementById("bg-image-list");
  if (!list) return;
  const files = await invoke<string[]>("list_background_images").catch(() => [] as string[]);
  const chosen = currentSettings.backgroundImage;
  const names = chosen && !files.includes(chosen) ? [...files, chosen] : files;
  const row = (name: string, label: string, i18nKey?: string): HTMLElement =>
    radioRow({
      group: "setting-bg-image",
      value: name,
      checked: chosen === name,
      disabled: false,
      label,
      i18nKey,
      onPick: () => {
        currentSettings.backgroundImage = name;
        commitConfig();
        void syncBackgroundImage();
      },
    });
  list.replaceChildren(
    row("", i18n.t("settings.terminal.background_none"), "settings.terminal.background_none"),
    ...names.map((n) => row(n, n)),
  );
}

function syncSettingsUI(): void {
  void fillBackgroundList();
  const fontSize = document.getElementById("setting-font-size") as HTMLInputElement;
  const fontSizeValue = document.getElementById("font-size-value");
  const fontFamily = document.getElementById("setting-font-family") as HTMLInputElement | null;
  const theme = document.getElementById("setting-theme") as HTMLSelectElement;
  const cursorStyle = document.getElementById("setting-cursor-style") as HTMLSelectElement;
  const cursorBlink = document.getElementById("setting-cursor-blink") as HTMLInputElement;
  const language = document.getElementById("setting-language") as HTMLSelectElement;

  if (fontSize) fontSize.value = String(currentSettings.fontSize);
  if (fontSizeValue) fontSizeValue.textContent = String(currentSettings.fontSize);
  const lineHeightEl = document.getElementById("setting-line-height") as HTMLInputElement | null;
  const lh = lineHeightOf(currentSettings.lineHeight);
  if (lineHeightEl) lineHeightEl.value = String(lh);
  const lineHeightLabel = document.getElementById("line-height-value");
  if (lineHeightLabel) lineHeightLabel.textContent = lh.toFixed(2);
  const scrollbackEl = document.getElementById("setting-scrollback") as HTMLSelectElement | null;
  if (scrollbackEl) {
    scrollbackEl.value = String(scrollbackOf(currentSettings.scrollback));
  }
  if (fontFamily) fontFamily.value = fontLabel(currentSettings.fontFamily);
  showFontMissing("font-family-missing", currentSettings.fontFamily);
  if (theme) {
    addUserThemeOptions(theme);
    theme.value = currentSettings.theme;
  }
  if (cursorStyle) cursorStyle.value = currentSettings.cursorStyle;
  const progressStyleEl = document.getElementById("setting-progress-style") as HTMLSelectElement | null;
  if (progressStyleEl) progressStyleEl.value = progressStyleOf(currentSettings.progressStyle);
  syncEffectPage();
  const progressColorEl = document.getElementById("setting-progress-color") as HTMLSelectElement | null;
  if (progressColorEl) progressColorEl.value = progressColorOf(currentSettings.progressColor);
  const newTabCwd = document.getElementById("setting-new-tab-cwd") as HTMLSelectElement | null;
  if (newTabCwd) newTabCwd.value = currentSettings.newTabCwd;
  if (cursorBlink) cursorBlink.checked = currentSettings.cursorBlink;
  const copyOnSelect = document.getElementById("setting-copy-on-select") as HTMLInputElement | null;
  if (copyOnSelect) copyOnSelect.checked = currentSettings.copyOnSelect;
  const footerGit = document.getElementById("setting-footer-git") as HTMLInputElement | null;
  if (footerGit) footerGit.checked = currentSettings.footerGit;
  const boardIntro = document.getElementById("setting-board-intro") as HTMLInputElement | null;
  if (boardIntro) boardIntro.checked = currentSettings.boardIntro;

  // Background dim/blur (dim 0–1 maps to a 0–100 slider)
  const bgDim = document.getElementById("setting-bg-dim") as HTMLInputElement;
  const bgDimValue = document.getElementById("bg-dim-value");
  const bgDimPct = String(Math.round(currentSettings.backgroundDim * 100));
  if (bgDim) bgDim.value = bgDimPct;
  if (bgDimValue) bgDimValue.textContent = bgDimPct;
  const bgBlur = document.getElementById("setting-bg-blur") as HTMLInputElement;
  const bgBlurValue = document.getElementById("bg-blur-value");
  if (bgBlur) bgBlur.value = String(currentSettings.backgroundBlur);
  if (bgBlurValue) bgBlurValue.textContent = String(currentSettings.backgroundBlur);
  // Background colour picker. Unset (= theme colour) shows the theme's colour (a picker has no "empty").
  bgColorPicker?.setValue(
    currentSettings.backgroundColor || (effectiveTheme().terminal.background ?? "#000000"),
  );

  // Language sync
  if (language) language.value = i18n.getLanguage();

  // UI Font sync
  const uiFontFamily = document.getElementById("setting-ui-font-family") as HTMLInputElement | null;
  if (uiFontFamily) uiFontFamily.value = fontLabel(currentSettings.uiFontFamily);
  showFontMissing("ui-font-family-missing", currentSettings.uiFontFamily);
  const uiFontSize = document.getElementById("setting-ui-font-size") as HTMLInputElement;
  const uiFontSizeValue = document.getElementById("ui-font-size-value");
  const clampedUiSize = Math.min(UI_FONT_SIZE_MAX, Math.max(UI_FONT_SIZE_MIN, Math.round(currentSettings.uiFontSize)));
  if (uiFontSize) uiFontSize.value = String(clampedUiSize);
  if (uiFontSizeValue) uiFontSizeValue.textContent = String(clampedUiSize);
}

// ─── DRY Listener Helpers ─────────────────────────────

/** Brings the scheme choices in line with `$ARGOTTY_SPACE/argotty/themes/` (`user:<name>`). Idempotent.
 *  Schemes of removed files are dropped (the current one stays, so the box is not emptied). */
function addUserThemeOptions(select: HTMLSelectElement): void {
  for (const o of Array.from(select.options)) {
    if (o.value.startsWith(USER_THEME_PREFIX) && !(o.value in THEMES) && o.value !== currentSettings.theme) o.remove();
  }
  const have = new Set(Array.from(select.options, (o) => o.value));
  // Even if the chosen user scheme's file has not arrived yet, the box shows its name (`applyLoadedConfig`).
  const keys = Object.keys(THEMES);
  if (currentSettings.theme.startsWith(USER_THEME_PREFIX) && !keys.includes(currentSettings.theme)) keys.push(currentSettings.theme);
  for (const key of keys) {
    if (!key.startsWith(USER_THEME_PREFIX) || have.has(key)) continue;
    const o = document.createElement("option");
    o.value = key;
    o.textContent = key.slice(USER_THEME_PREFIX.length); // name only (a location after it overflowed the box)
    select.appendChild(o);
  }
}

/** Whether the font exists on this machine. `document.fonts.check` returns true even for missing fonts, so
 *  compare widths: if text drawn with just the generics (monospace / serif) and with the font in front match
 *  for both, it is missing. */
function fontInstalled(name: string): boolean {
  if (name === SARASA) return true; // bundled (@font-face)
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return true; // if it cannot be measured, do not say it is missing
  const sample = "mmmmmmmmmmlli1WWあ";
  const width = (font: string) => {
    ctx.font = `32px ${font}`;
    return ctx.measureText(sample).width;
  };
  const q = `"${name.replace(/"/g, "")}"`;
  return ["monospace", "serif"].some((g) => width(`${q}, ${g}`) !== width(g));
}

/** Shows "not installed" under the field only when the typed font is missing. */
function showFontMissing(noteId: string, value: string): void {
  const note = document.getElementById(noteId);
  if (!note) return;
  note.classList.toggle("hidden", fontInstalled(fontLabel(value)));
}

/** A font field: pick from suggestions or type a name. One name is remembered and `fontStack.ts` builds the stack.
 *  Same shape for the terminal (`fontFamily`) and the UI (`uiFontFamily`). */
function bindFontField(
  inputId: string, noteId: string, key: "fontFamily" | "uiFontFamily", apply: () => void,
): void {
  const input = document.getElementById(inputId) as HTMLInputElement | null;
  const list = document.getElementById("font-family-choices"); // suggestions shared by both fields
  if (!input) return;
  if (list && list.childElementCount === 0) {
    for (const name of FONT_CHOICES) {
      const o = document.createElement("option");
      o.value = name;
      list.appendChild(o);
    }
  }
  input.addEventListener("change", () => {
    const name = input.value.trim() || SARASA;
    input.value = name;
    currentSettings[key] = name;
    showFontMissing(noteId, name);
    apply();
    saveSettings();
  });
}

/** Registers a select's listener, updates the setting and saves, in one line */
function bindSelect<K extends keyof typeof currentSettings>(
  id: string, key: K, apply: () => void = applySettingsToAll,
): void {
  const el = document.getElementById(id) as HTMLSelectElement | null;
  if (!el) return;
  el.addEventListener("change", () => {
    (currentSettings as Record<string, unknown>)[key] = el.value;
    saveSettings();
    apply();
  });
}

/** Registers a checkbox's listener, updates the setting and saves, in one line */
function bindCheckbox<K extends keyof typeof currentSettings>(
  id: string, key: K, apply: () => void = applySettingsToAll,
): void {
  const el = document.getElementById(id) as HTMLInputElement | null;
  if (!el) return;
  el.addEventListener("change", () => {
    (currentSettings as Record<string, unknown>)[key] = el.checked;
    saveSettings();
    apply();
  });
}


export function initSettingsListeners(): void {
  initLicenses();
  initAbout();
  initStartupSize();
  initProfilePage();
  initPluginPage();
  initUpdate();

  installDiagCopy();

  // ─ ConfigOrchestrator already did the initial sync with the backend in setup() ─

  // Backdrop click to close
  const backdrop = document.getElementById("settings-backdrop");
  if (backdrop) {
    // `click`, not `pointerdown`: closing on pointerdown lets the click on release reach whatever is
    // underneath.
    backdrop.addEventListener("click", () => toggleSettings(false));
  }

  // Close button (×) to close
  const closeBtn = document.getElementById("settings-close-btn");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => toggleSettings(false));
  }

  // Left navigation: category switching (desktop)
  document.querySelectorAll<HTMLElement>(".settings-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      settingsCat = btn.dataset.cat ?? "general";
      applySettingsCategory();
    });
  });

  // Fill the shortcut column of Help per OS (both the main window and the desktop settings window come here).
  populateShortcutKeys();
  populateCwdHelp();

  // Esc closes settings
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    // While a confirmation `<dialog>` is open, Esc closes only the dialog.
    if (document.querySelector("dialog[open]")) return;
    const overlay = document.getElementById("settings-overlay");
    if (overlay && !overlay.classList.contains("hidden")) {
      e.preventDefault();
      e.stopPropagation();
      toggleSettings(false);
    }
  });

  // Language (special: delegates to i18n manager)
  // The language lives in localStorage (owned by i18n), not in AppConfig, so it is not on the config bus.
  // Switching in the settings window would not retranslate the terminal window, so it is broadcast to webviews.
  // Receivers only call `i18n.setLanguage()`, which is idempotent, so an echo to the sender is harmless.
  const language = document.getElementById("setting-language") as HTMLSelectElement;
  if (language) {
    language.addEventListener("change", () => {
      const lang = language.value as LanguageCode;
      i18n.setLanguage(lang);
      syncEffectPage(); // look up plugin display names again (dictionary text is retranslated through `data-i18n`)
      emit("language-changed", lang).catch(console.error);
    });
  }

  // Font Size (special: range input + live value display)
  // The window is not resized (changing the font changes cols×rows, as in VS Code's terminal): the user
  // decides the window size and the font is the grain within it.
  const fontSize = document.getElementById("setting-font-size") as HTMLInputElement;
  const fontSizeValue = document.getElementById("font-size-value");
  if (fontSize) {
    fontSize.addEventListener("input", () => {
      currentSettings.fontSize = parseInt(fontSize.value, 10);
      if (fontSizeValue) fontSizeValue.textContent = fontSize.value;
      applySettingsToAll(); // live preview (reflow with the window fixed)
      previewConfig(); // not written while dragging
    });
    fontSize.addEventListener("change", saveSettings); // commit on release
  }

  // Line height: same manner as font size (preview while dragging, save on release).
  const lineHeight = document.getElementById("setting-line-height") as HTMLInputElement | null;
  const lineHeightValue = document.getElementById("line-height-value");
  if (lineHeight) {
    lineHeight.addEventListener("input", () => {
      currentSettings.lineHeight = lineHeightOf(lineHeight.value);
      if (lineHeightValue) lineHeightValue.textContent = currentSettings.lineHeight.toFixed(2);
      applySettingsToAll();
      previewConfig();
    });
    lineHeight.addEventListener("change", saveSettings);
  }

  // Scrollback: the choices are in index.html (same as SCROLLBACK_CHOICES in `termMetrics.ts`). Stored as a
  // number (bindSelect stores strings).
  const scrollback = document.getElementById("setting-scrollback") as HTMLSelectElement | null;
  if (scrollback) {
    scrollback.addEventListener("change", () => {
      currentSettings.scrollback = scrollbackOf(scrollback.value);
      applySettingsToAll();
      saveSettings();
    });
  }

  // UI font size (range 12–16, live value; affects only the chrome, not terminal geometry)
  const uiFontSize = document.getElementById("setting-ui-font-size") as HTMLInputElement;
  const uiFontSizeValue = document.getElementById("ui-font-size-value");
  if (uiFontSize) {
    uiFontSize.addEventListener("input", () => {
      currentSettings.uiFontSize = parseInt(uiFontSize.value, 10);
      if (uiFontSizeValue) uiFontSizeValue.textContent = uiFontSize.value;
      applyUIFont();
      previewConfig(); // not written while dragging
    });
    uiFontSize.addEventListener("change", saveSettings); // commit on release
  }

  // ─ DRY bindings ─────────────────────────────────────
  bindFontField("setting-font-family", "font-family-missing", "fontFamily", applySettingsToAll);
  bindFontField("setting-ui-font-family", "ui-font-family-missing", "uiFontFamily", applyUIFont);
  bindSelect("setting-theme", "theme");
  bindSelect("setting-cursor-style", "cursorStyle");
  // Shape and colour of the progress line: replace visible lines on the spot (nothing applies to the terminal
  // itself).
  bindSelect("setting-progress-style", "progressStyle", () => restyleProgressBars());
  bindSelect("setting-progress-color", "progressColor", () => restyleProgressBars());
  bindCheckbox("setting-effect-enabled", "effectEnabled", () => {
    syncEffectPage();
    applyEffect(activeEffect(currentSettings));
  });
  bindCheckbox("setting-backdrop-enabled", "backdropEnabled", () => {
    syncEffectPage();
    applyBackdrop(chosenBackdrop(currentSettings));
  });
  // Nothing applies to the terminal (takes effect on the next tab), so saving is enough.
  bindSelect("setting-new-tab-cwd", "newTabCwd", () => {});
  bindCheckbox("setting-cursor-blink", "cursorBlink");
  bindCheckbox("setting-copy-on-select", "copyOnSelect", () => {}); // from the next selection; nothing applies to the terminal
  bindCheckbox("setting-board-intro", "boardIntro", () => {}); // the board redraws every 500ms, so from the next round
  bindCheckbox("setting-footer-git", "footerGit", applyFooterGitSetting); // turning it on checks the current pane, off clears it (`gitStatus.ts`)

  // ─ Background photo (the space's `argotty/backgrounds/`; list in `fillBackgroundList`) ─
  window.addEventListener("focus", () => void fillBackgroundList()); // a file was put in the folder, or arrived
  // +: lighten the chosen photo, copy it into the folder and use it as the background.
  const bgInput = document.getElementById("bg-image-input") as HTMLInputElement | null;
  // The Mac also accepts HEIC. Unless declared, WebKit converts it into a temporary file with six characters
  // appended to the name. The WebViews on Linux and Windows cannot read HEIC, so it is not declared there.
  if (bgInput && isMac()) bgInput.accept += ",image/heic,image/heif";
  document.getElementById("btn-bg-image-add")?.addEventListener("click", () => bgInput?.click());
  bgInput?.addEventListener("change", () => {
    const file = bgInput.files?.[0];
    bgInput.value = ""; // so that picking the same file again fires change
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = await downscaleDataUrl(String(reader.result));
        currentSettings.backgroundImage = await invoke<string>("save_background_image", { dataUrl, fileName: file.name });
        commitConfig();
        void syncBackgroundImage();
        void fillBackgroundList();
      } catch (e) {
        console.warn("[background] could not add the picture", e);
      }
    };
    reader.readAsDataURL(file);
  });

  // Background dim/blur sliders (preview while dragging, commit on release)
  const bgDimEl = document.getElementById("setting-bg-dim") as HTMLInputElement | null;
  const bgDimVal = document.getElementById("bg-dim-value");
  if (bgDimEl) {
    bgDimEl.addEventListener("input", () => {
      currentSettings.backgroundDim = parseInt(bgDimEl.value, 10) / 100;
      if (bgDimVal) bgDimVal.textContent = bgDimEl.value;
      applySettingsToAll();
      previewConfig();
    });
    bgDimEl.addEventListener("change", saveSettings);
  }
  const bgBlurEl = document.getElementById("setting-bg-blur") as HTMLInputElement | null;
  const bgBlurVal = document.getElementById("bg-blur-value");
  if (bgBlurEl) {
    bgBlurEl.addEventListener("input", () => {
      currentSettings.backgroundBlur = parseInt(bgBlurEl.value, 10);
      if (bgBlurVal) bgBlurVal.textContent = bgBlurEl.value;
      applySettingsToAll();
      previewConfig();
    });
    bgBlurEl.addEventListener("change", saveSettings);
  }

  // Background colour (our own picker). Applied live while dragging but not written (preview); committed on
  // release. Reset returns to the theme colour (override = empty string). "Back to theme" differs from
  // "happening to pick the theme's colour", so there must be a way to leave it empty (a picker has no unset
  // state).
  const bgColorHost = document.getElementById("bg-color-picker");
  if (bgColorHost) {
    bgColorPicker = createColorPicker(
      bgColorHost,
      currentSettings.backgroundColor || (effectiveTheme().terminal.background ?? "#000000"),
      (hex) => {
        currentSettings.backgroundColor = hex;
        applySettingsToAll();
        previewConfig();
      },
      (hex) => {
        currentSettings.backgroundColor = hex;
        applySettingsToAll();
        saveSettings();
      },
    );
  }
  document.getElementById("btn-bg-color-reset")?.addEventListener("click", () => {
    currentSettings.backgroundColor = "";
    applySettingsToAll(); // apply first so the theme colour is settled, then feed the picker
    bgColorPicker?.setValue(effectiveTheme().terminal.background ?? "#000000");
    saveSettings();
  });
}

