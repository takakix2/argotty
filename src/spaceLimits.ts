// spaceLimits.ts — what this person's space carries (the server's `space_plans`). Pure.
//
// Free: text only (as git tells it: `space_fs.rs` `TextCheck`), 10 MB a file. With a plan: any file, 30 MB a file.
// The server refuses the same things; saying it here keeps them off the wire and out of the
// "something to send" check every tick (otherwise a refused file would be tried again every 15 seconds).

export type SpaceLimits = { maxFile: number; anyFile: boolean };
/** Until the server's list says (or a server too old to say): carry everything the scan found. */
export const UNKNOWN_LIMITS: SpaceLimits = { maxFile: Number.POSITIVE_INFINITY, anyFile: true };

/** Why a file is not carried, or null when it is. */
export function notCarried(f: { path: string; size: number; text?: boolean }, limits: SpaceLimits): string | null {
  if (!limits.anyFile && f.text === false) return "not_text";
  if (f.size > limits.maxFile) return "over_limit";
  return null;
}

/** The scan as this space carries it: what is not carried moves to `skipped` (it stays on this computer). */
export function withinLimits<F extends { path: string; size: number; text?: boolean }, S extends { files: F[]; skipped: { path: string; reason: string }[] }>(
  scan: S,
  limits: SpaceLimits,
): S {
  const out: F[] = [];
  const skipped = [...scan.skipped];
  for (const f of scan.files) {
    const why = notCarried(f, limits);
    if (why) skipped.push({ path: f.path, reason: why });
    else out.push(f);
  }
  return skipped.length === scan.skipped.length ? scan : { ...scan, files: out, skipped };
}
