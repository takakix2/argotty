// spaceName.ts — whether a name is usable inside the space ("rename" in `boardSpace.ts`). Pure.

/** Unusable names (same rules as `valid_part` / `is_ignored` in `space_fs.rs`, so names that would stop being
 *  carried are refused too). */
export function validSpaceName(name: string): boolean {
  return (
    name !== "" &&
    name === name.trim() &&
    !name.startsWith(".") &&
    !name.endsWith(".") &&
    !name.startsWith("~$") &&
    !name.toLowerCase().endsWith(".tmp") &&
    !/[\\/:*?"<>|\u0000-\u001f]/.test(name)
  );
}

/** The folder to put new items in (`""` is the top). `key` is the selected item's key (`boardSpace.ts`):
 *  folders are
 *  `dir/`, files are paths (anything after a `\0` is ignored). A folder: inside it; a file: its folder. */
export function targetFolder(key: string | null): string {
  if (!key) return "";
  const path = key.split("\u0000")[0];
  if (path.endsWith("/")) return path.slice(0, -1);
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
}
