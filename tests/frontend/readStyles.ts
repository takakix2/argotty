import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** `src/styles.css` with its `@import`s inlined, in cascade order: what the app actually loads. */
export function readStyles(): string {
  const entry = join(import.meta.dir, "../../src/styles.css");
  const css = readFileSync(entry, "utf8").replace(/^@import "(.+)";\n/gm, (_, path: string) =>
    readFileSync(join(dirname(entry), path), "utf8"));
  if (css.includes("@import")) throw new Error("an @import in styles.css was not inlined");
  return css;
}
