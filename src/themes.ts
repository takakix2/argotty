import { ITheme } from "@xterm/xterm";
import { terminalFontStack } from "./fontStack";
import { lineHeightOf, scrollbackOf } from "./termMetrics";
import { invoke } from "@tauri-apps/api/core";
import { isUserTheme, registerUserThemes, USER_THEME_PREFIX } from "./userThemes";
import { isWindows } from "./platform";

// ─── Theme Presets ────────────────────────────────────
// The terminal's 16-color ANSI palettes (xterm ITheme). This is not the chrome design system
// (--accent-color and friends).
export const THEMES: Record<string, { terminal: ITheme; bg: string }> = {
  lethe: {
    bg: "#14161C",
    terminal: {
      background: "#14161C",
      foreground: "#E2E8F0",
      cursor: "#A3E635",
      cursorAccent: "#000000",
      selectionBackground: "rgba(163, 230, 53, 0.3)",
      black: "#1E293B", red: "#F87171", green: "#4ADE80", yellow: "#FACC15",
      blue: "#60A5FA", magenta: "#C084FC", cyan: "#22D3EE", white: "#F8FAFC",
      brightBlack: "#475569", brightRed: "#FCA5A5", brightGreen: "#86EFAC",
      brightYellow: "#FEF08A", brightBlue: "#93C5FD", brightMagenta: "#D8B4FE",
      brightCyan: "#67E8F9", brightWhite: "#FFFFFF"
    }
  },
  light: {
    bg: "#FAFAFA",
    terminal: {
      background: "#FAFAFA",
      foreground: "#1E293B",
      cursor: "#334155",
      cursorAccent: "#FFFFFF",
      selectionBackground: "rgba(59, 130, 246, 0.2)",
      black: "#1E293B", red: "#DC2626", green: "#16A34A", yellow: "#CA8A04",
      blue: "#2563EB", magenta: "#9333EA", cyan: "#0891B2", white: "#F1F5F9",
      brightBlack: "#64748B", brightRed: "#EF4444", brightGreen: "#22C55E",
      brightYellow: "#EAB308", brightBlue: "#3B82F6", brightMagenta: "#A855F7",
      brightCyan: "#06B6D4", brightWhite: "#FFFFFF"
    }
  },
  classic: {
    bg: "#1C1C1C",
    terminal: {
      background: "#1C1C1C",
      foreground: "#D4D4D4",
      cursor: "#AEAFAD",
      cursorAccent: "#000000",
      selectionBackground: "rgba(255, 255, 255, 0.2)",
      black: "#000000", red: "#CD3131", green: "#0DBC79", yellow: "#E5E510",
      blue: "#2472C8", magenta: "#BC3FBC", cyan: "#11A8CD", white: "#E5E5E5",
      brightBlack: "#666666", brightRed: "#F14C4C", brightGreen: "#23D18B",
      brightYellow: "#F5F543", brightBlue: "#3B8EEA", brightMagenta: "#D670D6",
      brightCyan: "#29B8DB", brightWhite: "#FFFFFF"
    }
  },
  // Nord (the official palette from nordtheme.com): Polar Night background with muted Frost/Aurora colours.
  nord: {
    bg: "#2E3440",
    terminal: {
      background: "#2E3440",
      foreground: "#D8DEE9",
      cursor: "#D8DEE9",
      cursorAccent: "#2E3440",
      selectionBackground: "rgba(76, 86, 106, 0.5)",
      black: "#3B4252", red: "#BF616A", green: "#A3BE8C", yellow: "#EBCB8B",
      blue: "#81A1C1", magenta: "#B48EAD", cyan: "#88C0D0", white: "#E5E9F0",
      brightBlack: "#4C566A", brightRed: "#BF616A", brightGreen: "#A3BE8C",
      brightYellow: "#EBCB8B", brightBlue: "#81A1C1", brightMagenta: "#B48EAD",
      brightCyan: "#8FBCBB", brightWhite: "#ECEFF4"
    }
  },
  // Tokyo Night (the "night" style of folke/tokyonight.nvim): deep navy with blue-violet accents.
  tokyonight: {
    bg: "#1A1B26",
    terminal: {
      background: "#1A1B26",
      foreground: "#C0CAF5",
      cursor: "#C0CAF5",
      cursorAccent: "#1A1B26",
      selectionBackground: "rgba(40, 52, 87, 0.8)",
      black: "#15161E", red: "#F7768E", green: "#9ECE6A", yellow: "#E0AF68",
      blue: "#7AA2F7", magenta: "#BB9AF7", cyan: "#7DCFFF", white: "#A9B1D6",
      brightBlack: "#414868", brightRed: "#F7768E", brightGreen: "#9ECE6A",
      brightYellow: "#E0AF68", brightBlue: "#7AA2F7", brightMagenta: "#BB9AF7",
      brightCyan: "#7DCFFF", brightWhite: "#C0CAF5"
    }
  }
};

// ─── Current Settings ─────────────────────────────────

/** Default terminal font size (first run, and what ⌘0 / Ctrl+0 returns to). The user's saved setting
 *  (config.toml) takes precedence. Keep it equal to the Rust default
 *  (`font_size` in `config.rs`); `tests/frontend/fontDefault.test.ts` fails if they differ. */
export const FIRST_RUN_FONT_SIZE = 14;

const DEFAULT_SETTINGS = {
  fontSize: FIRST_RUN_FONT_SIZE,
  fontFamily: '"Sarasa Term J", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
  theme: "lethe",
  cursorStyle: "block" as "block" | "underline" | "bar",
  cursorBlink: true,
  // The next three (dialect / showExtraKeys / semiAutoSshRestore) are unused here but kept as
  // fields of config.toml, so that reading and writing the file does not drop them.
  dialect: "bash" as "bash" | "hermes",
  showExtraKeys: true,
  uiTheme: "dark" as "dark" | "light" | "system",
  semiAutoSshRestore: false,
  // The shell a new pane opens (`defaultShellChoice.ts` decides). All run on a PTY:
  //   "" (default) / "login" / "$SHELL": `$SHELL` (powershell.exe on Windows, `default_shell` in `pty.rs`)
  //   anything else ("hsh" / "zsh" / "/bin/fish" / an absolute path): that name, falling back to
  //   `$SHELL` if it cannot be started.
  // Shells are started as login shells only on macOS (through `login(1)`, see `pty.rs`); elsewhere
  // "login" does not make a login shell.
  // To enter another shell temporarily, type its name in a pane.
  defaultShell: "",
  // Font of the UI chrome (tabs, footer, settings), independent of the terminal font.
  uiFontFamily: '"Sarasa Term J", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace',
  // Limited to 12–16 so chrome with fixed px dimensions does not break (clamped when applied).
  uiFontSize: 14,
  // Scrim opacity 0–1 over the terminal background picture (darkens it for legibility).
  backgroundDim: 0.5,
  // Blur radius (px) of the background picture; 0 = none.
  backgroundBlur: 0,
  // Where a new tab or pane starts: "home" (default, $HOME) or "inherit" (the PWD of the tab that was
  // being viewed). The host decides this, not the shell.
  newTabCwd: "home" as "home" | "inherit",
  // Override of the terminal background ("#RRGGBB"); empty = the theme's own.
  // Themes set foreground, cursor and ANSI colours too, but the background alone is a strong
  // preference, so it can be overridden.
  backgroundColor: "",
  backgroundImage: "",
  // Screen effect (`effectRules.ts`): whether to use it (off by default) and which look
  // ("scanlines" / "phosphor-green" / "phosphor-amber" / a name added by a plugin, such as "crt"; "" =
  // none chosen). Scanlines drawn over the terminal. The look is kept while off.
  effectEnabled: false,
  effect: "",
  // Live background (moves behind the text, `backdrop.ts`): whether to use it (off by default) and
  // which look ("sakura" / "" = none chosen). A separate layer and switch from screen effects; the look
  // is kept while off.
  backdropEnabled: false,
  backdrop: "",
  // Plugins (`pluginLoader.ts`): whether to load them (off by default) and the names turned on.
  pluginsEnabled: false,
  plugins: [] as string[],
  // Name of the selected profile (`profilePage.ts`); empty = none. Only Rust commands change it
  // (Rust ignores what is sent on save, `save` in `config.rs`).
  profile: "",
  // Font size of the board only (px); 0 = follow the UI font (`boardFont.ts`). Changed by zooming on the board.
  boardFontSize: 0,
  // Whether the footer is shown (toggled from the ☰ menu, `panes.ts`). On by default.
  footerVisible: true,
  // Copy to the clipboard when a selection is finished (`copyOnSelect.ts`). On by default.
  copyOnSelect: true,
  // Whether the footer shows the current pane's git state (`gitStatus.ts`). On by default.
  footerGit: true,
  // Whether to show the intro while your own board section is empty (`boardIntro.ts`, like vim's `:intro`).
  // On by default.
  boardIntro: true,
  // Line height (xterm lineHeight, 1.0–2.0) and scrollback lines (`termMetrics.ts`).
  lineHeight: 1.0,
  scrollback: 10_000,
  // Shape and colour of the busy indicator (`progressRules.ts`).
  progressStyle: "ghostty",
  progressColor: "blue",
  // Key binding overrides (`[keybind]`, readKeybind in `keymap.ts`): action → "ctrl+shift+f" ("" unbinds).
  keybind: {} as Record<string, string>,
};

/** Allowed UI font size (the upper bound before fixed px chrome and the 11rem select width break). */
export const UI_FONT_SIZE_MIN = 12;
export const UI_FONT_SIZE_MAX = 16;

// Initialized with the defaults. In main.ts's DOMContentLoaded the config is read from the Rust
// backend (config.toml) and applied by applyLoadedConfig().
export const currentSettings = { ...DEFAULT_SETTINGS };

/// Overwrites currentSettings with the config read from the Rust backend.
/// Merges safely even if fields are missing from the backend JSON.
export function applyLoadedConfig(config: Partial<typeof DEFAULT_SETTINGS>): void {
  Object.assign(currentSettings, config);
  // A saved theme that was removed or is unknown is normalized to the default, or the settings
  // <select> would show nothing (selectedIndex=-1).
  // Own colour schemes (`user:<name>`) keep their name: the file may arrive later through the space
  // sync (`user_themes.rs`), and rewriting it would push the default scheme back to other computers on
  // the next save. `effectiveTheme` paints the default meanwhile, and the watcher (`themeWatch.ts`)
  // repaints when the file arrives.
  if (!(currentSettings.theme in THEMES) && !isUserTheme(currentSettings.theme)) currentSettings.theme = DEFAULT_SETTINGS.theme;
}

/** The effective fontFamily for the terminal: the chosen font first, the bundled Sarasa Term J after it
 *  (for Japanese), see `fontStack.ts`. */
export function resolvedFontFamily(): string {
  return terminalFontStack(currentSettings.fontFamily);
}

// The terminal canvas is transparent only when something is shown behind it (a background picture or
// a moving background). Otherwise it is opaque (theme background), which avoids alpha-compositing the
// canvas over #terminal-backdrop every frame on weak GPUs and keeps scrolling light. With nothing
// behind, it looks the same either way.
// Set in applyBackgroundImage (`backgroundImage.ts`) and applyBackdrop (`backdrop.ts`); both apply it
// to open terminals through `refreshTerminalTransparency` (`backgroundImage.ts`).
let backgroundImageActive = false;
let backdropMotionActive = false;
/** Also writes the transparency to `<html data-term-transparent>` (read by CSS for the effect colour on
 *  `.pane-body`). */
function markTransparency(): void {
  if (typeof document !== "undefined") document.documentElement.toggleAttribute("data-term-transparent", isTerminalTransparent());
}
export function setBackgroundImageActive(active: boolean): void {
  backgroundImageActive = active;
  markTransparency();
}
export function setBackdropMotionActive(active: boolean): void {
  backdropMotionActive = active;
  markTransparency();
}
/** Whether the terminal is transparent (a background picture or a moving background is behind it). */
export function isTerminalTransparent(): boolean {
  return backgroundImageActive || backdropMotionActive;
}

/**
 * Effective theme = the selected theme plus the user's background override (`backgroundColor`).
 *
 * Everything that touches the background colour goes through here (terminal canvas, body,
 * `--term-bg`, footer). A theme has separate `bg` (page) and `terminal.background` fields, and the
 * override applies to both, so consumers of "the theme background" pick it up automatically.
 */
export function effectiveTheme(): (typeof THEMES)[string] {
  const t = THEMES[currentSettings.theme] ?? THEMES["lethe"];
  const bg = currentSettings.backgroundColor?.trim();
  if (!bg) return t;
  return { ...t, bg, terminal: { ...t.terminal, background: bg } };
}

/** RGB (0–255) of a colour. Reads `#rgb` / `#rrggbb` / `#rrggbbaa` and `rgb()` / `rgba()` (alpha dropped);
 *  null if unreadable. */
export function rgbOf(color: string): [number, number, number] | null {
  const c = color.trim().toLowerCase();
  let rgb: number[] | null = null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(c);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1].slice(0, 6);
    rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  } else {
    const fn = /^rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/.exec(c);
    if (fn) rgb = [fn[1], fn[2], fn[3]].map(Number);
  }
  if (!rgb || rgb.some((v) => !Number.isFinite(v) || v > 255)) return null;
  return [rgb[0], rgb[1], rgb[2]];
}

/** Relative luminance (WCAG formula, 0–1); null if unreadable. */
export function luminanceOf(color: string): number | null {
  const rgb = rgbOf(color);
  if (!rgb) return null;
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Light or dark; null if unreadable.
 * The boundary is relative luminance 0.179, where black and white text have equal contrast (WCAG).
 */
export function shadeOf(color: string): "light" | "dark" | null {
  const l = luminanceOf(color);
  return l === null ? null : l > 0.179 ? "light" : "dark";
}

/** WCAG contrast ratio of two colours (1–21); null if either is unreadable. */
export function contrastRatio(a: string, b: string): number | null {
  const la = luminanceOf(a);
  const lb = luminanceOf(b);
  if (la === null || lb === null) return null;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Whether windows (settings, menus, sheets) may be painted in the scheme's colours: when text and
 *  background contrast at least 4.5:1 (WCAG AA). Otherwise the neutral light/dark greys are used, so
 *  the settings window never becomes unreadable. */
export const SCHEME_CHROME_MIN_CONTRAST = 4.5;
export function schemeChromeReadable(fg: string, bg: string): boolean {
  const r = contrastRatio(fg, bg);
  return r !== null && r >= SCHEME_CHROME_MIN_CONTRAST;
}

/** `"r, g, b"` of `bg` mixed with `amount` (0–1) of `fg` (the form of `--bg-sheet-rgb`); null if
 *  unreadable. Sheet backgrounds use the same "4% text colour over the background" as board cards. */
export function mixRgbTriple(fg: string, bg: string, amount: number): string | null {
  const a = rgbOf(fg);
  const b = rgbOf(bg);
  if (!a || !b) return null;
  return a.map((v, i) => Math.round(b[i] + (v - b[i]) * amount)).join(", ");
}

/** Light or dark for the UI: that of the current terminal background (override included); dark if unreadable. */
export function uiShade(): "light" | "dark" {
  const t = effectiveTheme();
  return shadeOf(t.terminal.background ?? "") ?? shadeOf(t.bg) ?? "dark";
}

/**
 * How far text must stand out from what is behind it (xterm.js recolours only the glyphs that fall short).
 * Programs that assume a black screen write in white and yellow (PowerShell: arguments, numbers, commands),
 * which vanish on `light`. The palette itself stays, so white on a coloured bar is still white. 1 = off:
 * the dark schemes keep their colours exactly.
 */
export function minimumContrast(): number {
  return currentSettings.theme === "light" ? 4.5 : 1;
}

/** The canvas background while something is behind it. Alpha 0 draws nothing, but xterm.js still measures
 *  contrast against its RGB, so `light` keeps its own: against black, dark text would be turned white. */
export function transparentBackground(): string {
  const rgb = minimumContrast() > 1 ? rgbOf(effectiveTheme().terminal.background ?? "") : null;
  return `rgba(${(rgb ?? [0, 0, 0]).map(Math.round).join(",")},0)`;
}

export function getTermOptions() {
  const themeData = effectiveTheme();
  // Transparent only with a background picture; otherwise opaque (theme background), lighter for the GPU.
  const transparent = isTerminalTransparent();
  return {
    fontFamily: resolvedFontFamily(),
    fontSize: currentSettings.fontSize,
    fontWeight: "500" as const,
    lineHeight: lineHeightOf(currentSettings.lineHeight),
    scrollback: scrollbackOf(currentSettings.scrollback),
    cursorBlink: currentSettings.cursorBlink,
    cursorStyle: currentSettings.cursorStyle,
    // No cursor in inactive panes (the default 'outline' leaves hollow cursors in unfocused panes of a
    // split). The active frame and the footer's ▯ i/n already say which pane has focus.
    cursorInactiveStyle: "none" as const,
    // Transparent (α=0) over a background so the picture in #terminal-backdrop shows through, else the
    // opaque theme background. themeData.terminal is left unmodified, since the footer and others read
    // it as the real background colour.
    theme: transparent
      ? { ...themeData.terminal, background: transparentBackground() }
      : { ...themeData.terminal },
    minimumContrastRatio: minimumContrast(),
    // Allow the proposed API that Unicode11Addon needs. Without it activation fails, CJK / full-width /
    // emoji widths fall back to Unicode v6, and wrapping and cursor position drift.
    allowProposedApi: true,
    // Transparency only with a background picture; opaque composites faster.
    allowTransparency: transparent,
    // Alt+click cursor movement is `clickToMove.ts` (counts characters). xterm.js's own counts cells and
    // overshoots across wide characters, so it is off.
    altClickMovesCursor: false,
    // Rewrap the cursor's line too when the width changes, and keep the cursor on its character (upstream's
    // 6.0 option, added by `patches/`). Windows only: the ConPTY rewraps its own copy and repaints nothing,
    // so without this the tail of a prompt is lost when a pane narrows and typing lands on top of it.
    // Unix shells redraw the prompt themselves.
    reflowCursorLine: isWindows(),
  };
}

/** Adds the colour schemes in `$ARGOTTY_SPACE/argotty/themes/` to THEMES (`userThemes.ts`). Call it
 *  before reading the config: `applyLoadedConfig` resets names not in THEMES to the default. */
export async function loadUserThemes(): Promise<void> {
  try {
    const files = await invoke<{ name: string; text: string }[]>("list_user_themes");
    registerUserThemes(files, THEMES);
  } catch (e) {
    console.warn("[themes] could not read $ARGOTTY_SPACE/argotty/themes", e);
  }
}

/** Rereads `$ARGOTTY_SPACE/argotty/themes/` (when files change, `themeWatch.ts`). Removed schemes leave
 *  the choices; if the selected one is gone, `effectiveTheme` paints the default (the setting stays, so
 *  restoring the file restores it). */
export async function reloadUserThemes(): Promise<void> {
  for (const key of Object.keys(THEMES)) if (key.startsWith(USER_THEME_PREFIX)) delete THEMES[key];
  await loadUserThemes();
}
