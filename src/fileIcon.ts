// fileIcon.ts: the icon on tree rows (space, "Changes" tab): name → Nerd Font glyph. Pure (no DOM).
//
// The glyphs are Font Awesome (`nf-fa-*`, included in Nerd Font); use only ones present in the bundled
// `Symbols Nerd Font Mono`.
// Looks follow Lethe_UI_Kit's `FileTree`: folders in the accent color (`is-folder`), files subdued.

const FOLDER = ""; // fa-folder
const FOLDER_OPEN = ""; // fa-folder_open
const FILE = ""; // fa-file_o
const TEXT = ""; // fa-file_text_o
const MARKDOWN = ""; // oct-markdown
const IMAGE = ""; // fa-file_picture_o
const CODE = ""; // fa-file_code_o
const SHELL = ""; // fa-terminal
const ARCHIVE = ""; // fa-file_zipper
const PDF = ""; // fa-file_pdf_o
const AUDIO = ""; // fa-file_sound_o
const VIDEO = ""; // fa-file_video_o

/** Downloads something not yet fetched (in place of the space's ⤓). */
export const CLOUD_DOWNLOAD = ""; // fa-cloud_download

const BY_EXT: Record<string, string> = {};
const put = (icon: string, exts: string) => {
  for (const e of exts.split(" ")) BY_EXT[e] = icon;
};
put(MARKDOWN, "md markdown mdx");
put(IMAGE, "png jpg jpeg gif webp avif bmp svg ico heic tif tiff");
put(CODE, "ts tsx js jsx mjs cjs rs py go rb java c h cc cpp hpp cs swift kt kts json jsonc toml yaml yml xml html htm css scss lua zig sql vue svelte dart php");
put(SHELL, "sh bash zsh fish ps1 psm1 bat cmd nu");
put(ARCHIVE, "zip tar gz tgz bz2 xz 7z rar zst lz4 cbz");
put(PDF, "pdf");
put(AUDIO, "mp3 wav flac ogg m4a aac opus");
put(VIDEO, "mp4 mov mkv webm avi m4v");
put(TEXT, "txt log csv tsv rst ini conf cfg env lock");

/** A file's icon, by extension (case-insensitive); unknown ones get a blank page. */
export function fileIcon(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return /^(Makefile|Dockerfile|Justfile)$/.test(base) ? CODE : FILE;
  return BY_EXT[base.slice(dot + 1).toLowerCase()] ?? FILE;
}

export function folderIcon(open: boolean): string {
  return open ? FOLDER_OPEN : FOLDER;
}

/** Folder open/closed chevrons (fa-chevron_down / _right); the text ▸ ▾ were too small to see. */
export function chevron(open: boolean): string {
  return open ? "" : "";
}
