// conptyNotice.ts: turns the ConPTY bundled on Windows (`conpty.dll` + `OpenConsole.exe`) into rows like
// those on the license screen (`licenses.ts`).
//
// The notices generator only counts packages, so these two, fetched from NuGet, are outside it (as
// with `fontNotices.ts`). They are added here.
// The text is `public/licenses/microsoft-terminal-LICENSE.txt`, the same file the installer ships as
// `OpenConsole-LICENSE.txt` (`scripts/conpty.mjs`).
// Shown on Windows only (the others do not include them); the caller (`licenses.ts`) decides.

import type { NoticesIndex } from "./licenses";
import { copyrightLines } from "./fontNotices";

/** The text the page reads (a name under `public/`). */
export const CONPTY_LICENSE_FILE = "licenses/microsoft-terminal-LICENSE.txt";
/** The bundled version. Must equal `CONPTY_VERSION` in `scripts/conpty.mjs` (a test checks). */
export const CONPTY_VERSION = "1.25.261109001";

/** Builds the index from the loaded text. If it could not be read, no row (no empty license shown). */
export function conptyNoticesIndex(text: string): NoticesIndex {
  const empty: NoticesIndex = { v: 2, subject: "Bundled ConPTY", counts: { crates: 0, npm: 0 }, licenses: [], packages: [] };
  if (!text) return empty;
  const id = 200_000; // does not collide with the generator's or the fonts' ids
  return {
    ...empty,
    licenses: [{ id, name: "MIT", file: CONPTY_LICENSE_FILE, text }],
    packages: [
      {
        ecosystem: "nuget",
        name: "Microsoft.Windows.Console.ConPTY (conpty.dll, OpenConsole.exe)",
        version: CONPTY_VERSION,
        spdx: "MIT",
        url: "https://github.com/microsoft/terminal",
        licenses: [{ id, path: CONPTY_LICENSE_FILE }],
        copyright: copyrightLines(text),
      },
    ],
  };
}
