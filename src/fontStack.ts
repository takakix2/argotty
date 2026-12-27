// fontStack.ts: the terminal font stack.
//
// The chosen font comes first and Sarasa Term J after it: Latin text uses the chosen font, and Japanese it
// lacks falls back to Sarasa. xterm.js places full-width characters in 2 cells using the Unicode 11 table,
// so columns stay aligned (glyph size and height may not match; choosing Sarasa again fixes that).
// Choosing Sarasa Term J uses Sarasa only.
//
// The setting may hold one name (`JetBrains Mono`) or a CSS list (`"A", B, monospace`). The long lists
// written by older versions (`"Sarasa Term J", ui-monospace, …`) are read as they are.

export const SARASA = "Sarasa Term J";
/** The bundled Nerd Font symbols (private use area only, see the unicode-range in `styles.css`). No effect on
 *  Latin or Japanese text. */
export const NERD_SYMBOLS = "Symbols Nerd Font Mono";
const FALLBACK = `"${NERD_SYMBOLS}", "${SARASA}", ui-monospace, monospace`;

/** Choices offered in settings (free input also works). Fonts that are not installed fall back to Sarasa. */
export const FONT_CHOICES = [
  SARASA,
  "JetBrains Mono",
  "Fira Code",
  "Cascadia Mono",
  "SF Mono",
  "Menlo",
  "Consolas",
  "DejaVu Sans Mono",
  "Ubuntu Mono",
  "Courier New",
];

// List written by an older version's choice -> name (so the settings screen can show a name).
const OLD_PRESETS: Record<string, string> = {
  '"Sarasa Term J", ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace': SARASA,
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace': "SF Mono",
  '"JetBrains Mono", monospace': "JetBrains Mono",
  '"Fira Code", monospace': "Fira Code",
  "Menlo, monospace": "Menlo",
  '"Courier New", monospace': "Courier New",
};

const GENERIC = new Set(["monospace", "ui-monospace", "sans-serif", "serif", "system-ui"]);

function families(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim().replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
}

/** What the settings field shows as the name for a setting value. */
export function fontLabel(value: string | undefined): string {
  const v = (value ?? "").trim();
  if (!v) return SARASA;
  if (OLD_PRESETS[v]) return OLD_PRESETS[v];
  const first = families(v).find((f) => !GENERIC.has(f.toLowerCase()));
  return first ?? SARASA;
}

/** CSS font-family handed to the terminal: the chosen font first, Sarasa after it (catches Japanese). */
export function terminalFontStack(value: string | undefined): string {
  const v = (value ?? "").trim();
  if (!v || families(v).length === 0) return FALLBACK;
  const named = families(v).filter((f) => !GENERIC.has(f.toLowerCase()));
  if (named.length === 0) return FALLBACK;
  // Sarasa chosen (or the old default list): Sarasa only.
  if (named[0] === SARASA) return FALLBACK;
  const quoted = named.filter((f) => f !== SARASA).map((f) => `"${f.replace(/"/g, "")}"`);
  return `${quoted.join(", ")}, ${FALLBACK}`;
}
