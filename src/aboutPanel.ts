// aboutPanel.ts — diagnostics of the About screen (Settings → General → click the version number) and copying them.

import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { sessions, activeSessionId } from "./session";
import { i18n } from "./i18n";
import { rendererDiagLine } from "./rendererDiag";
import { aboutDiagLines } from "./aboutDiag";

/**
 * Fill the diagnostics for bug reports on the About screen.
 *
 * Here rather than as a terminal command: after ssh a command would report the remote machine. The settings
 * screen can only mean the app itself.
 *
 * Beta builds always show the expiry line (`enforced`) so that whoever reads a report can tell at once whether
 * the build is old. Product builds have no expiry and omit it.
 */
async function populateDiagnostics(): Promise<void> {
  const pre = document.querySelector<HTMLElement>("#diag-text");
  if (!pre) return;

  const version = await getVersion().catch(() => "unknown");

  // The build time identifies the build uniquely, so reports can tell which build of the same version it is.
  // Shown in UTC (and labeled so): a string that depends on the reader's time zone would make the same build look
  // different to different people.
  const buildEpoch = await invoke<number>("app_build_epoch").catch(() => 0);
  const build = buildEpoch > 0
    ? `${new Date(buildEpoch * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`
    : "unknown";
  // The real OS version (e.g. `macOS 15.1`, Rust's `os_version`).
  const os = await invoke<string | null>("os_version").catch(() => null);

  // What draws the terminal. If WebGL cannot be used or is lost, the app logs one `console.warn` and silently falls
  // back to Canvas: nothing shows on screen. The cost of full-screen redraws then changes by an order of magnitude,
  // so reports of "slow terminal" can be split by this line first.
  // The settings window has no terminal and omits it (`rendererDiagLine` returns `null`).
  const active = sessions.get(activeSessionId);
  const renderer = rendererDiagLine(active?.rendererStatus, active?.rendererLostCount ?? 0);

  const beta = await invoke<{ enforced: boolean; expired: boolean; expiresAt: number }>(
    "beta_expiry_status",
  ).catch(() => null);
  let betaExpires: string | null = null;
  if (beta?.enforced) {
    const ms = beta.expiresAt * 1000;
    const days = Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
    betaExpires = `${new Date(ms).toISOString().slice(0, 10)} (${days} days left)`;
  }

  // Device name and WebView version are in the User-Agent, decisive for IME / keyboard reports: the copy gets all
  // of it, the screen only the engine version (`aboutDiag.ts`).
  const { shown, copied } = aboutDiagLines({
    version,
    os,
    built: build,
    renderer,
    betaExpires,
    userAgent: navigator.userAgent,
  });
  pre.textContent = shown.join("\n");
  pre.dataset.copy = copied.join("\n");
}

/**
 * The full-screen sub-screen of About (version information and the entry to licenses).
 *
 * Opened from the version number in Settings → General → About Argotty.
 *
 * Diagnostics are re-collected every time it opens: the version does not change, but the `renderer` line can (a
 * lost WebGL context falls back to Canvas), and values from when Settings was opened could misreport the state.
 * `Credits` is one level further down, at `z-index: 110` (reason in `styles.css`).
 */
export function initAbout(): void {
  const openBtn = document.querySelector<HTMLButtonElement>("#about-open");
  const overlay = document.querySelector<HTMLElement>("#about-overlay");
  const closeBtn = document.querySelector<HTMLButtonElement>("#about-close");
  if (!openBtn || !overlay || !closeBtn) return;
  // The entry is the version number itself (index.html); the tooltip says what opens.
  openBtn.title = i18n.t("settings.general.version_details");

  const close = () => {
    overlay.classList.add("hidden");
    overlay.setAttribute("aria-hidden", "true");
  };

  openBtn.addEventListener("click", () => {
    overlay.classList.remove("hidden");
    overlay.setAttribute("aria-hidden", "false");
    void populateDiagnostics();
  });

  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || overlay.classList.contains("hidden")) return;
    // If Credits is open, it closes first. Its handler also calls `stopPropagation`, but do not depend on the
    // order of registration.
    const credits = document.querySelector<HTMLElement>("#licenses-overlay");
    if (credits && !credits.classList.contains("hidden")) return;
    e.stopPropagation(); // do not close the settings sheet too
    close();
  });
}

/** "Copy" in About: puts the whole diagnostics on the clipboard (called from `initSettingsListeners`). */
export function installDiagCopy(): void {
  // Copy the whole text in one press, so reporting a bug takes no selecting.
  const diagCopy = document.querySelector<HTMLButtonElement>("#diag-copy");
  diagCopy?.addEventListener("click", () => {
    // Paste `data-copy`, not the on-screen text (it has the whole User-Agent, `aboutDiag.ts`).
    const pre = document.querySelector<HTMLElement>("#diag-text");
    const text = pre?.dataset.copy || pre?.textContent || "";
    if (!text) return;
    void writeText(text)
      .then(() => {
        diagCopy.textContent = i18n.t("settings.help.about_copied");
        setTimeout(() => {
          diagCopy.textContent = i18n.t("settings.help.about_copy");
        }, 1500);
      })
      .catch(() => {
        /* A failed copy is not fatal (the text is on screen). */
      });
  });
}
