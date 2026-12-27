// spaceSelection.ts — multiple selection and clipboard keys for the space tab (`boardSpace.ts`). Pure.
//
// Selection works like a file manager: plain click selects one, Ctrl (⌘) toggles, Shift selects a range, Ctrl (⌘)+A
// selects all. A right-click on a selected item keeps the selection.
// Keys are row keys (`boardSpace.ts`): folders are `dir/`, files are paths, commands inside a note are
// `<path>\0cmd<n>`.

export const SUB = "\u0000";

export type Picked = { keys: Set<string>; anchor: string | null };

export type Mods = { toggle: boolean; range: boolean };

/** The selection after a click. `order` is the on-screen row order (used for ranges). */
export function pickOnClick(p: Picked, key: string, mods: Mods, order: readonly string[]): Picked {
  if (mods.range && p.anchor !== null) {
    const a = order.indexOf(p.anchor);
    const b = order.indexOf(key);
    if (a >= 0 && b >= 0) {
      const range = order.slice(Math.min(a, b), Math.max(a, b) + 1).filter((k) => !k.includes(SUB));
      const keys = mods.toggle ? new Set([...p.keys, ...range]) : new Set(range);
      return { keys, anchor: p.anchor };
    }
  }
  if (mods.toggle) {
    const keys = new Set(p.keys);
    if (keys.has(key)) keys.delete(key);
    else keys.add(key);
    return { keys, anchor: key };
  }
  return { keys: new Set([key]), anchor: key };
}

/** Select everything (commands inside notes are not items, so they are left out). */
export function pickAll(order: readonly string[]): Picked {
  const keys = order.filter((k) => !k.includes(SUB));
  return { keys: new Set(keys), anchor: keys[0] ?? null };
}

/** Turn selected keys into the list of things to operate on: a command counts as its note, and items under a
 *  selected folder are dropped (the folder carries them). */
export function pickedRoots(keys: Iterable<string>): string[] {
  const all = [...new Set([...keys].map((k) => k.split(SUB)[0]))].filter((k) => k !== "");
  const dirs = all.filter((k) => k.endsWith("/")).map((d) => d.toLowerCase());
  return all
    .filter((k) => !dirs.some((d) => k.toLowerCase() !== d && k.toLowerCase().startsWith(d)))
    .sort((a, b) => a.localeCompare(b));
}

/** Path from a key (strips a folder's trailing `/`). */
export function keyPath(key: string): string {
  return key.endsWith("/") ? key.slice(0, -1) : key;
}

/** If an absolute path is inside the space directory, the path within the space ('/'-separated); otherwise null. */
export function insideSpace(dir: string, path: string, windows: boolean): string | null {
  if (!dir) return null;
  const sep = windows ? "\\" : "/";
  const norm = (s: string) => (windows ? s.toLowerCase() : s);
  if (!norm(path).startsWith(norm(dir + sep))) return null;
  const rel = path.slice(dir.length + 1);
  return windows ? rel.split("\\").join("/") : rel;
}

export type SpaceShortcut = "copy" | "cut" | "paste" | "selectAll" | "delete" | "clear";

/** Keys the space tab listens for. ⌘ on Mac, Ctrl elsewhere (no Shift or Alt, so Ctrl+Shift+C / V stay
 *  terminal copy/paste). */
export function matchSpaceShortcut(e: KeyboardEvent, mac: boolean): SpaceShortcut | null {
  if (e.isComposing || e.keyCode === 229) return null;
  const cmd = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (cmd && !e.shiftKey && !e.altKey) {
    switch (e.key.toLowerCase()) {
      case "c": return "copy";
      case "x": return "cut";
      case "v": return "paste";
      case "a": return "selectAll";
      case "backspace": return mac ? "delete" : null; // ⌘⌫ = Finder's "Move to Trash"
    }
    return null;
  }
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  if (e.key === "Delete") return "delete";
  if (e.key === "Escape") return "clear";
  return null;
}
