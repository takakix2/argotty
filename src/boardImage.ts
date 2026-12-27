// boardImage.ts: draws the board's `![description](/path/a.png)` as a picture (`board.ts` runs it before showing).
//
// The use: an agent's image or screenshot shows beside the terminal instead of having to be opened by path.
// - Only files on this machine. Rust (`board_image.rs`) reads and checks them; the page gets only the bytes.
//   Network images are not loaded (viewing one would tell the server, and text can be smuggled out in the URL).
// - When one cannot be shown, the alternative text stays with a one-line reason (so the writer can fix it, as
//   with diagrams).
// - A file rewritten under the same name is redrawn (`imagesChanged`; the board's text does not change).

import { invoke } from "@tauri-apps/api/core";
import { i18n } from "./i18n";

/** Larger pictures are not shown (some small files open to an enormous size). */
const MAX_PIXELS = 100_000_000;

/** Words for why a picture is not shown (from Rust's `board_image.rs`, plus `broken` added here) → message keys. */
const REASONS: Record<string, string> = {
  remote: "board.image.remote",
  relative: "board.image.relative",
  missing: "board.image.missing",
  "not-picture": "board.image.not_picture",
  "too-big": "board.image.too_big",
  broken: "board.image.broken",
};

/** The message key for a reason. An unknown word (an IPC failure and the like) gives null and is shown as is. */
export const reasonKey = (code: string): string | null => REASONS[code] ?? null;

interface Shown {
  stamp: string;
  /** The blob: URL of the loaded picture (null if it could not be shown). */
  url: string | null;
}

/** The images now shown (path as written → as of when read). */
let shown = new Map<string, Shown>();

const stampsOf = (paths: string[]): Promise<string[]> => invoke<string[]>("board_image_stamps", { paths });

/** Whether a shown image's file has changed since it was read (rewritten, removed, or created later). */
export async function imagesChanged(): Promise<boolean> {
  if (shown.size === 0) return false;
  const stamps = await stampsOf([...shown.keys()]);
  return [...shown.values()].some((s, i) => s.stamp !== stamps[i]);
}

function load(url: string, alt: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.className = "board-image-picture";
    img.alt = alt;
    img.title = i18n.t("board.image.open");
    img.draggable = false;
    img.onload = () => {
      if (img.naturalWidth * img.naturalHeight > MAX_PIXELS) return reject("too-big");
      // A picture with a valid header but truncated data still fires onload (an empty box): show it only
      // after it decodes fully.
      img.decode().then(() => resolve(img), () => reject("broken"));
    };
    img.onerror = () => reject("broken");
    img.src = url;
  });
}

function note(code: string): HTMLElement {
  const key = reasonKey(code);
  const e = document.createElement("span");
  e.className = "board-image-note";
  e.textContent = i18n.t("board.image.failed", { reason: key ? i18n.t(key) : code });
  return e;
}

/** Replaces the images in `content` with pictures. A picture read before is not re-read if the file is
 *  unchanged. */
export async function drawImages(content: HTMLElement): Promise<void> {
  const spans = [...content.querySelectorAll<HTMLElement>(".board-image")];
  const before = shown;
  const next = new Map<string, Shown>();
  const paths = [...new Set(spans.map((s) => s.dataset.path ?? ""))];
  // Take the stamps before the contents: if a file changes while being read, the next pass sees the difference.
  const stamps = paths.length > 0 ? await stampsOf(paths) : [];
  const failed = new Map<string, string>();
  await Promise.all(
    paths.map(async (path, i) => {
      const old = before.get(path);
      if (old?.url && old.stamp === stamps[i]) {
        next.set(path, old);
        return;
      }
      const entry: Shown = { stamp: stamps[i] ?? "", url: null };
      next.set(path, entry);
      try {
        entry.url = URL.createObjectURL(new Blob([await invoke<ArrayBuffer>("board_image", { path })]));
      } catch (e) {
        failed.set(path, String(e));
      }
    }),
  );
  await Promise.all(
    spans.map(async (span) => {
      const path = span.dataset.path ?? "";
      const url = next.get(path)?.url;
      try {
        if (!url) throw failed.get(path) ?? "broken";
        span.replaceChildren(await load(url, span.textContent ?? ""));
      } catch (e) {
        span.append(note(String(e)));
      }
    }),
  );
  shown = next;
  for (const [path, old] of before) if (old.url && next.get(path) !== old) URL.revokeObjectURL(old.url);
}

/** Clicking a picture on the board shows it over the whole window. Another click or a key press closes it. */
export function handleImageClick(target: EventTarget | null): boolean {
  const picture = (target as HTMLElement | null)?.closest<HTMLImageElement>(".board-image-picture");
  if (!picture) return false;
  const view = document.createElement("div");
  view.className = "board-image-view";
  const img = new Image();
  img.src = picture.src;
  img.alt = picture.alt;
  img.draggable = false;
  view.append(img);
  const close = (): void => {
    view.remove();
    document.removeEventListener("keydown", onKey, true);
  };
  // No typing blind into the terminal behind the picture. Esc only closes; other keys close and go on to the
  // terminal.
  const onKey = (e: KeyboardEvent): void => {
    if (["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
    }
    close();
  };
  view.addEventListener("click", close);
  document.addEventListener("keydown", onKey, true);
  document.body.append(view);
  return true;
}
