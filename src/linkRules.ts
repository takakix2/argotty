// linkRules.ts: decides whether a terminal link is opened (`terminalLinks.ts`). Imports nothing, so tests
// can load it alone.

/** Whether this click asks to open (⌘ on macOS, Ctrl elsewhere). A plain click is left to selection and
 *  cursor movement. */
export function wantsOpen(e: { ctrlKey: boolean; metaKey: boolean }, mac: boolean): boolean {
  return mac ? e.metaKey : e.ctrlKey;
}

/** Whether the target may be opened outside (same rule as `links.rs::is_web_link`; rejected before it is shown). */
export function isWebUrl(url: string): boolean {
  const s = url.trim().toLowerCase();
  return s.startsWith("https://") || s.startsWith("http://");
}
