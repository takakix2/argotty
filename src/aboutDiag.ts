/**
 * Builds the diagnostics shown in About (Settings → General → Version [Details]). Pure: touches neither the DOM nor
 * Tauri (the caller collects the values).
 *
 * What is shown and what Copy puts on the clipboard differ: the screen is read by a person, so only the WebView
 * engine version is taken from the User-Agent; the copy goes into bug reports, which need the machine details, so
 * it carries the whole User-Agent.
 */

export interface AboutDiagInput {
  /** App version (`getVersion()`). */
  version: string;
  /** OS version (e.g. `macOS 15.1`, from Rust's `os_version`). `null` if unavailable. */
  os: string | null;
  /** Build time (`YYYY-MM-DD HH:MM UTC`). */
  built: string;
  /** The answer of `rendererDiagLine` (`renderer: webgl` ...). `null` if there is no terminal. */
  renderer: string | null;
  /** Beta expiry (`YYYY-MM-DD (N days left)`). `null` when not enforced. */
  betaExpires: string | null;
  userAgent: string;
}

/**
 * Extract only the rendering engine version from a User-Agent, or `null`.
 *
 * - macOS / Linux (WebKit): `AppleWebKit/605.1.15`
 * - Windows (WebView2): `Chrome/131.0.…`, since `AppleWebKit/537.36` there is a fixed decoration and Chrome
 *   carries the real version
 */
export function engineFromUserAgent(ua: string): string | null {
  const chrome = /\bChrome\/[\d.]+/.exec(ua);
  if (chrome) return chrome[0];
  const webkit = /\bAppleWebKit\/[\d.]+/.exec(ua);
  return webkit ? webkit[0] : null;
}

/**
 * Lines shown on screen (`shown`) and lines to copy (`copied`). Only the last line differs.
 *
 * The first line is "product + version" without a label (the value names the product). The others are `label:
 * value`, the form `renderer:` already had and that a test (`rendererDiag.test.ts`) pins.
 */
export function aboutDiagLines(input: AboutDiagInput): { shown: string[]; copied: string[] } {
  const head = [`argotty ${input.version}`, `os: ${input.os ?? "unknown"}`, `built: ${input.built}`];
  if (input.renderer) head.push(input.renderer);
  if (input.betaExpires) head.push(`beta expires: ${input.betaExpires}`);

  const engine = engineFromUserAgent(input.userAgent);
  return {
    shown: engine ? [...head, `engine: ${engine}`] : [...head, `ua: ${input.userAgent}`],
    copied: [...head, `ua: ${input.userAgent}`],
  };
}
