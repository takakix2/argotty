// rendererDiag.ts: reports what is drawing the terminal, for the diagnostics panel.
//
// The WebGL addon falls back to canvas with only a console warning, both when it fails to load and when
// the context is lost later, and on screen it just looks slow. Release builds have no devtools, so the
// state is shown in settings, where it can be pasted into a report.


/** How one terminal is being drawn.
 *
 * Keep `unavailable` and `lost` apart: the first means GL never loaded (driver, WebView settings,
 * blocklist), the second that it loaded and was taken away later (usually memory pressure). Both draw
 * with canvas but are fixed in different places. */
export type RendererStatus = "webgl" | "unavailable" | "lost";

/** Builds the line for the diagnostics panel. The core touches neither DOM nor GL.
 *
 * `null` when there is no terminal: settings can be open in a separate window
 * (`isSettingsView()`), which has no terminal, so answering `canvas` would be false. */
export function rendererDiagLine(
  status: RendererStatus | undefined,
  lostCount = 0,
): string | null {
  if (!status) return null;
  const head =
    status === "webgl"
      ? // The count is shown because this looks fixed afterwards: context loss happens under memory
        // pressure and reopening the tab reattaches, so the state is back to `webgl` by the time a
        // report is written. "webgl now, lost N times so far" keeps the evidence of the slow moment.
        lostCount > 0
        ? `renderer: webgl (lost ×${lostCount} so far)`
        : "renderer: webgl"
      : status === "lost"
        ? "renderer: canvas (webgl context lost)"
        : "renderer: canvas (webgl unavailable)";
  return head;
}
