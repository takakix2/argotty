// uiState.ts: state (`~/.argo/state.toml`, `src-tauri/src/ui_state.rs`).
//
// Unlike settings (`config.toml`, `currentSettings`), these change through use: whether the board is open,
// and how wide it is. They live in a separate file so that switching profiles or syncing them across
// machines does not move them. Only the main window owns them (the settings window leaves them alone).

import { invoke } from "@tauri-apps/api/core";

export const uiState = {
  /** Whether the board (the right sidebar, `board.ts`) is open. */
  boardOpen: false,
  /** Board width (CSS px). */
  boardWidth: 420,
};

/** Once at startup, before the board is built. Keeps the defaults if the file cannot be read. */
export async function loadUiState(): Promise<void> {
  try {
    Object.assign(uiState, await invoke<typeof uiState>("load_ui_state"));
  } catch (e) {
    console.warn("[uiState] could not be loaded, using defaults:", e);
  }
}

/** Writes the current state. */
export function saveUiState(): void {
  invoke("save_ui_state", { state: uiState }).catch(console.error);
}
