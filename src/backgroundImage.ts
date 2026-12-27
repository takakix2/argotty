// backgroundImage.ts: the terminal's background image (downscaling on import, and applying it to
// #terminal-backdrop).

import { invoke } from "@tauri-apps/api/core";
import { currentSettings, effectiveTheme, setBackgroundImageActive, isTerminalTransparent, transparentBackground } from "./themes";
import { sessions } from "./session";
import { isStorable } from "./pictureRules";
import { chosenBackdrop, sceneOf } from "./backdropRules";

/** Lightens a photo before display: fits the long edge into maxEdge and re-encodes it as JPEG (a large photo's
 *  data URL is heavy for CSS). The file itself is not changed. A small one (long edge <= maxEdge and at most
 *  keepBytes) is left as is (keeping PNG transparency and the like), as is one that cannot be read or grows.
 *  "Left as is" by size applies only to formats the folder accepts (HEIC is smaller than JPEG and would stay
 *  HEIC). */
export async function downscaleDataUrl(dataUrl: string, maxEdge = 1920, quality = 0.82, keepBytes = 400 * 1024): Promise<string> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("image decode failed"));
      im.src = dataUrl;
    });
    const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
    const storable = isStorable(dataUrl);
    if (storable && longEdge <= maxEdge && dataUrl.length * 0.75 <= keepBytes) return dataUrl;
    const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const encoded = canvas.toDataURL("image/jpeg", quality);
    return !storable || encoded.length < dataUrl.length ? encoded : dataUrl;
  } catch (e) {
    console.error("background image downscale failed, using original:", e);
    return dataUrl;
  }
}

/** Drives the background image layer (#terminal-backdrop ::before) with a data URL.
 *  null or empty removes it (theme background only). Photos live in the space's `argotty/backgrounds/`. */
export function applyBackgroundImage(dataUrl: string | null): void {
  const root = document.documentElement;
  const active = !!(dataUrl && dataUrl.length > 0);
  if (active) {
    // A data URL contains no '"', so double quotes wrap it safely.
    root.style.setProperty("--term-bg-image", `url("${dataUrl}")`);
  } else {
    root.style.setProperty("--term-bg-image", "none");
  }
  // Whether the terminal canvas is transparent depends on whether anything is behind it (background image or
  // motion); without one it is opaque, which is lighter on the GPU.
  const before = isTerminalTransparent();
  setBackgroundImageActive(active);
  refreshTerminalTransparency(before);
}

/** Applies a change of transparency (compared with `before`) to open terminals. At startup it is settled before
 *  any terminal exists, so nothing happens. Adding or removing an image or motion in settings repaints them. */
export function refreshTerminalTransparency(before: boolean): void {
  const transparent = isTerminalTransparent();
  if (transparent === before) return;
  const themeBg = effectiveTheme().bg; // honour a background override (the override colour when transparency is turned off)
  for (const session of sessions.values()) {
    const opts = session.terminal.options;
    opts.allowTransparency = transparent;
    opts.theme = transparent
      ? { ...opts.theme, background: transparentBackground() }
      : { ...opts.theme, background: themeBg };
  }
}

let shown = "";
let pending: Promise<void> = Promise.resolve();

/** Puts the photo named by the settings on screen. If the live backdrop has a photo (scenery), that one wins,
 *  falling back to the settings' photo when it is not on this machine. Does nothing if the name and the folder
 *  are unchanged (photos are large). Called at startup, on settings changes and by the one-second watch
 *  (`themeWatch.ts`, for files arriving later from another machine). Overlapping calls run one at a time. */
export function syncBackgroundImage(): Promise<void> {
  pending = pending.then(async () => {
    try {
      const names = [sceneOf(chosenBackdrop(currentSettings))?.image, currentSettings.backgroundImage].filter((n) => !!n);
      const key = names.length ? [...names, await invoke<string>("background_images_stamp")].join("\n") : "";
      if (key === shown) return;
      let data: string | null = null;
      for (const name of names) data ??= await invoke<string | null>("get_background_image", { name });
      applyBackgroundImage(data ? await downscaleDataUrl(data) : null);
      shown = key;
    } catch (e) {
      console.warn("[background] could not show the picture", e);
    }
  });
  return pending;
}

/** Looks every second (only while the window is in front), so a photo arriving later from another machine
 *  appears. */
export function watchBackgroundImage(): void {
  window.setInterval(() => {
    if (document.hasFocus()) void syncBackgroundImage();
  }, 1000);
}
