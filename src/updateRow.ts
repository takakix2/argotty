// updateRow.ts — the "Version" and "Update" row in Settings → General (pairs with `src-tauri/src/updater.rs`).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { i18n } from "./i18n";
import { watchUpdate } from "./updateWatch";

/** `UpdateView` of `updater.rs`. */
interface UpdateView {
  current: string;
  available: string | null;
  canInstall: boolean;
}

/** Result of pressing [Update] once. On success the app restarts, so a return means refused or failed. */
export type InstallOutcome =
  | { kind: "restarting" }
  | { kind: "confirm"; count: number }
  | { kind: "failed"; error: string };

/**
 * Call `install_update` and translate the reply into the next step on screen.
 * With running shells and `force` false, Rust refuses with `live_sessions:N`, which becomes `confirm`.
 */
export async function requestInstall(
  install: (force: boolean) => Promise<void>,
  force: boolean,
): Promise<InstallOutcome> {
  try {
    await install(force);
    return { kind: "restarting" };
  } catch (err: unknown) {
    const m = /^live_sessions:(\d+)$/.exec(String(err));
    if (m && !force) return { kind: "confirm", count: Number(m[1]) };
    return { kind: "failed", error: String(err) };
  }
}

/**
 * The "Version" row in General (the new-version note and [Update] share it; see `updater.rs`).
 * Installing happens only on a user action. If shells are running, state how many and ask to confirm
 * (restarting ends them all).
 *
 * Confirmation happens inside this row (first press shows the text and relabels the button, second press installs).
 * `window.confirm()` is not used: a WKWebView app without the confirm handler (`runJavaScriptConfirmPanel`,
 * which wry lacks) shows nothing and returns "Cancel", so [Update] would silently do nothing on macOS.
 */
export function initUpdate(): void {
  const versionEl = document.getElementById("app-version-value");
  const label = document.getElementById("update-label");
  const hint = document.getElementById("update-hint");
  const btn = document.getElementById("btn-update-install") as HTMLButtonElement | null;
  if (!versionEl || !label || !hint || !btn) return;

  // True only while the first press was refused and the confirmation text is shown. The next press installs
  // with force.
  let armed = false;
  const setArmed = (on: boolean): void => {
    armed = on;
    btn.textContent = i18n.t(on ? "settings.general.update_install_anyway" : "settings.general.update_install");
  };

  // The new-version note and [Update] live in the "Version" row (small text below, button next to the number).
  const setHint = (text: string): void => {
    hint.textContent = text;
    hint.classList.toggle("hidden", text === "");
  };
  const paint = (v: UpdateView): void => {
    setArmed(false);
    versionEl.textContent = v.current;
    label.classList.toggle("hidden", !v.available);
    btn.classList.toggle("hidden", !v.available || !v.canInstall);
    if (!v.available) {
      setHint("");
      return;
    }
    label.textContent = i18n.t("settings.general.update_available", { version: v.available });
    setHint(v.canInstall ? "" : i18n.t("settings.general.update_package_manager"));
  };
  // Listen first, then ask (`updateWatch.ts`).
  void watchUpdate<UpdateView>(
    (h) => listen<UpdateView>("update-changed", (e) => h(e.payload)),
    () => invoke<UpdateView>("update_status"),
    paint,
  );

  btn.addEventListener("click", () => {
    const force = armed;
    btn.disabled = true;
    btn.textContent = i18n.t("settings.general.update_installing");
    void requestInstall((f) => invoke<void>("install_update", { force: f }), force).then((out) => {
      btn.disabled = false;
      if (out.kind === "confirm") {
        setHint(i18n.t("settings.general.update_confirm", { count: String(out.count) }));
        setArmed(true);
        return;
      }
      setArmed(false);
      if (out.kind === "failed") setHint(i18n.t("settings.general.update_failed", { error: out.error }));
    });
  });
}
