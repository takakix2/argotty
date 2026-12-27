// osc52Rules.ts: reads the payload of OSC 52 ("put this on the clipboard"). Imports nothing, so tests can
// load it alone.

/** Longest base64 accepted (about 6 MB of text). Anything longer is dropped, not cut. */
const MAX_BASE64 = 8 * 1024 * 1024;

/** The text a program asks to put on the clipboard, or null when there is nothing to copy.
 *
 *  The payload is `<targets>;<base64>`. Targets are letters: `c` is the clipboard, `s` means the terminal's
 *  default, and empty means both. The primary selection alone (`p`) is not the clipboard, so it is ignored.
 *  `?` asks to read the clipboard and is refused: anything that can print here, a remote host or a crafted
 *  file included, could otherwise take what was copied elsewhere. An empty text would clear it; also ignored. */
export function clipboardTextFromOsc52(data: string): string | null {
  const at = data.indexOf(";");
  if (at < 0) return null;
  const targets = data.slice(0, at);
  if (targets !== "" && !/[cs]/.test(targets)) return null;
  const base64 = data.slice(at + 1);
  if (base64 === "" || base64 === "?" || base64.length > MAX_BASE64) return null;
  try {
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes) || null;
  } catch {
    return null; // not base64, or not UTF-8
  }
}
