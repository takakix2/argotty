// progressRules.ts: reads OSC 9;4 progress reports, from ConEmu (`progress.ts`). Imports nothing.
//
//   ESC ] 9 ; 4 ; <state> ; <value> ST
//   state: 0 clear / 1 value (0-100) / 2 error / 3 indeterminate (end unknown, moving) / 4 paused
//   The value is used with 1, 2 and 4 (optional for 2 and 4).

export type ProgressState = "clear" | "value" | "error" | "indeterminate" | "paused";

export interface Progress {
  state: ProgressState;
  /** 0-100. null for states without a value (clear / indeterminate, and error / paused without one). */
  value: number | null;
}

const STATES: Record<string, ProgressState> = {
  "0": "clear",
  "1": "value",
  "2": "error",
  "3": "indeterminate",
  "4": "paused",
};

/** Parses an OSC 9 payload (like `4;1;50`). `null` if it is not a progress report (`9;9` working directory
 *  and notification text go to other receivers). */
export function parseProgress(data: string): Progress | null {
  const m = /^4(?:;(\d*)(?:;(\d*))?)?$/.exec(data);
  if (!m) return null;
  const state = STATES[m[1] || "0"];
  if (!state) return null;
  if (state === "clear" || state === "indeterminate") return { state, value: null };
  const raw = m[2];
  const value = raw === undefined || raw === "" ? null : Math.min(100, Math.max(0, Number(raw)));
  if (state === "value") return { state, value: value ?? 0 };
  return { state, value };
}

/** Line style. An unknown value in config.toml falls back to the default (ghostty). */
export const PROGRESS_STYLES = ["ghostty", "material", "bar", "flow"] as const;
export type ProgressStyle = (typeof PROGRESS_STYLES)[number];
export function progressStyleOf(v: unknown): ProgressStyle {
  return (PROGRESS_STYLES as readonly unknown[]).includes(v) ? (v as ProgressStyle) : "ghostty";
}

/** Line color. Unknown values fall back to the default (blue). */
export const PROGRESS_COLORS = ["blue", "red", "orange", "accent"] as const;
export type ProgressColor = (typeof PROGRESS_COLORS)[number];
export function progressColorOf(v: unknown): ProgressColor {
  return (PROGRESS_COLORS as readonly unknown[]).includes(v) ? (v as ProgressColor) : "blue";
}
