// presetFiles.ts — reads screen effect and live backdrop presets from files
// (`$ARGOTTY_SPACE/argotty/effects/<name>.toml`).
// `type` ("effect" / "backdrop") says which one a file is. Other fields are only values and display names;
// each `*Rules.ts` sets the ranges.
import { invoke } from "@tauri-apps/api/core";
import { setFileEffectPresets } from "./effectRules";
import { setFileBackdropPresets } from "./backdropRules";

export interface PresetFile {
  name: string;
  data: Record<string, unknown>;
}

/** Sort the loaded files into the two registries. A missing or unknown `type` is skipped. */
export function registerPresetFiles(files: readonly PresetFile[]): void {
  setFileEffectPresets(files.filter((f) => f.data.type === "effect"));
  setFileBackdropPresets(files.filter((f) => f.data.type === "backdrop"));
}

export async function loadPresetFiles(): Promise<void> {
  registerPresetFiles(await invoke<PresetFile[]>("list_effect_files"));
}
