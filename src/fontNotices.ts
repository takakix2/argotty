// fontNotices.ts: shapes the licenses of the bundled fonts like the rows of the license screen (`licenses.ts`).
//
// The notice generator only counts Rust, npm and Gradle packages, so fonts placed in `public/fonts/` are
// added here (Sarasa is under OFL 1.1, which requires shipping the license text and copyright notice).
// The texts are the files bundled in `public/fonts/` (origins in `public/fonts/README.md`). Nothing is loaded
// here, so tests call it directly.

import type { NoticesIndex } from "./licenses";

/** The bundled fonts and the files holding their texts (names under `public/fonts/`). */
export const FONT_LICENSE_FILES = ["LICENSE-SarasaGothic.txt", "LICENSE-NerdFonts.txt", "README-NerdFontsSymbols.md"] as const;
type FontFile = (typeof FONT_LICENSE_FILES)[number];

/** The copyright lines at the head of a text (`Copyright …` / `Portions Copyright …`). */
export function copyrightLines(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => /^(portions\s+)?copyright\b/i.test(l));
}

/** Builds the license screen's index (the shape `renderNotices` draws) from the texts that loaded. A text
 *  that did not load gets no row. */
export function fontNoticesIndex(texts: Partial<Record<FontFile, string>>): NoticesIndex {
  const licenses: NoticesIndex["licenses"] = [];
  const add = (file: FontFile, name: string): { id: number; path: string }[] => {
    const text = texts[file];
    if (!text) return [];
    const id = 100_000 + licenses.length; // numbers that do not collide with the generator's index
    licenses.push({ id, name, file, text });
    return [{ id, path: `fonts/${file}` }];
  };
  const sarasa = add("LICENSE-SarasaGothic.txt", "SIL Open Font License 1.1");
  const nerd = [...add("LICENSE-NerdFonts.txt", "MIT"), ...add("README-NerdFontsSymbols.md", "Icon sets and their licences")];
  const packages: NoticesIndex["packages"] = [];
  if (sarasa.length) {
    packages.push({
      ecosystem: "font", name: "Sarasa Term J (subset)", version: "", spdx: "OFL-1.1",
      url: "https://github.com/be5invis/Sarasa-Gothic", licenses: sarasa,
      copyright: copyrightLines(texts["LICENSE-SarasaGothic.txt"] ?? ""),
    });
  }
  if (nerd.length) {
    packages.push({
      ecosystem: "font", name: "Symbols Nerd Font Mono", version: "3.5.1",
      spdx: "MIT AND CC-BY-4.0 AND Apache-2.0 AND OFL-1.1",
      url: "https://github.com/ryanoasis/nerd-fonts", licenses: nerd,
      copyright: copyrightLines(texts["LICENSE-NerdFonts.txt"] ?? ""),
    });
  }
  return { v: 2, subject: "Bundled fonts", counts: { crates: 0, npm: 0 }, licenses, packages };
}
