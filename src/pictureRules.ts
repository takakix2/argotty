// pictureRules.ts — which pictures can be stored as a background as they are (reads no DOM or IPC).

/** Formats the background folder accepts (`TYPES` in `background_images.rs`). Anything else (e.g. HEIC picked
 *  on a Mac) is always re-encoded to JPEG. */
export function isStorable(dataUrl: string): boolean {
  return /^data:image\/(jpeg|png|gif|webp);/.test(dataUrl);
}
