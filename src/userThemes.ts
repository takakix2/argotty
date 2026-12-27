// userThemes.ts: adds the colour schemes in `~/.argo/space/argotty/themes/<name>.toml` to the choices,
// named `user:<name>` so they cannot collide with the presets.
//
// Rust converts each TOML file (format in `src-tauri/src/user_themes.rs`) to Ghostty-style text, which is
// parsed here:
//      palette = 0=#1d1f21        … 0 to 15, the ANSI colours
//      background = 1d1f21        (`#` optional)
//      foreground = c5c8c6
//      cursor-color / cursor-text / selection-background / selection-foreground
// `#` starts a comment line and unknown keys are skipped. Background and foreground are required.
//
// Register these before loading settings, or an unknown scheme name is reset to the default.

import type { ITheme } from "@xterm/xterm";

export const USER_THEME_PREFIX = "user:";

/** Whether this is a scheme the user added (`user:<name>`). */
export function isUserTheme(key: string): boolean {
  return key.startsWith(USER_THEME_PREFIX);
}

const ANSI: (keyof ITheme)[] = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
];

const KEYS: Record<string, keyof ITheme> = {
  background: "background",
  foreground: "foreground",
  "cursor-color": "cursor",
  "cursor-text": "cursorAccent",
  "selection-background": "selectionBackground",
  "selection-foreground": "selectionForeground",
};

/** `#rgb` / `#rrggbb` (with or without `#`) to `#rrggbb`. `null` if not a colour. */
function color(raw: string): string | null {
  const v = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(v)) return `#${v.toUpperCase()}`;
  if (/^[0-9a-fA-F]{3}$/.test(v)) return `#${[...v].map((c) => c + c).join("").toUpperCase()}`;
  return null;
}

/** Reads a Ghostty theme file. `null` without background and foreground. */
export function parseGhosttyTheme(text: string): { terminal: ITheme; bg: string } | null {
  const t: ITheme = {};
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const eq = s.indexOf("=");
    if (eq < 0) continue;
    const key = s.slice(0, eq).trim();
    const value = s.slice(eq + 1).trim();
    if (key === "palette") {
      const m = /^(\d{1,2})\s*=\s*(.+)$/.exec(value);
      const i = m ? Number(m[1]) : -1;
      const c = m ? color(m[2]) : null;
      if (c && i >= 0 && i < ANSI.length) (t as Record<string, string>)[ANSI[i]] = c;
      continue;
    }
    const k = KEYS[key];
    const c = k ? color(value) : null;
    if (k && c) (t as Record<string, string>)[k] = c;
  }
  if (!t.background || !t.foreground) return null;
  return { terminal: t, bg: t.background };
}

/** Adds the readable schemes to `themes` as `user:<name>` and returns the added names (unreadable ones are
 *  skipped and logged). */
export function registerUserThemes(
  files: { name: string; text: string }[],
  themes: Record<string, { terminal: ITheme; bg: string }>,
): string[] {
  const added: string[] = [];
  for (const f of files) {
    const parsed = parseGhosttyTheme(f.text);
    if (!parsed) {
      console.warn(`[themes] $ARGOTTY_SPACE/argotty/themes/${f.name}.toml: no background / foreground — skipped`);
      continue;
    }
    const key = `${USER_THEME_PREFIX}${f.name}`;
    themes[key] = parsed;
    added.push(key);
  }
  return added;
}
