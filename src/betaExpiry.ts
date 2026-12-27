// Expiry of beta builds (hard stop), frontend side.
//
// Rust (`src-tauri/src/beta_expiry.rs`) is the source of truth. Builds without the `beta-expiry` feature return
// `enforced: false`, so this screen never appears (product builds have no expiry).
//
// When expired, the whole page is replaced without creating any terminal, session or workspace restore.
// A half-started app would let an old build keep being used.

import { invoke } from "@tauri-apps/api/core";
import { i18n } from "./i18n";

const RELEASES_URL = "https://argotty.navii.online/";

interface BetaExpiryStatus {
  enforced: boolean;
  expired: boolean;
  expiresAt: number;
}

/**
 * Draw the blocking screen and return `true` if expired.
 * The caller must abort initialization on `true`.
 */
export async function blockIfBetaExpired(): Promise<boolean> {
  let status: BetaExpiryStatus;
  try {
    status = await invoke<BetaExpiryStatus>("beta_expiry_status");
  } catch {
    // Let it through if the status cannot be determined: failing to start because of the expiry feature would
    // be worse.
    return false;
  }
  if (!status.enforced || !status.expired) return false;
  render(status.expiresAt);
  return true;
}

function render(expiresAt: number): void {
  const root = document.createElement("div");
  Object.assign(root.style, {
    position: "fixed",
    inset: "0",
    zIndex: "9999",
    background: "radial-gradient(120% 90% at 18% 0%, #0d1220 0%, #0b0f19 62%)",
    color: "#f8fafc",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "22px",
    padding: "32px",
    boxSizing: "border-box",
    textAlign: "center",
    fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  } as CSSStyleDeclaration);

  const brand = document.createElement("div");
  brand.style.fontFamily = "ui-monospace, 'SF Mono', Menlo, monospace";
  brand.style.fontSize = "20px";
  brand.style.fontWeight = "700";
  brand.style.letterSpacing = "-0.02em";
  const caret = document.createElement("span");
  caret.textContent = ">_";
  caret.style.color = "#38bdf8";
  caret.style.marginRight = "6px";
  // The app name.
  brand.append(caret, document.createTextNode("argotty"));

  const title = document.createElement("h1");
  title.textContent = i18n.t("beta.expired.title");
  title.style.margin = "0";
  title.style.fontSize = "26px";
  title.style.fontWeight = "800";
  title.style.letterSpacing = "-0.02em";

  const body = document.createElement("p");
  body.textContent = i18n.t("beta.expired.body");
  body.style.margin = "0";
  body.style.color = "#97a3b6";
  body.style.fontSize = "15px";
  body.style.lineHeight = "1.7";
  body.style.maxWidth = "34rem";

  const when = document.createElement("p");
  when.style.margin = "0";
  when.style.color = "#6b7688";
  when.style.fontSize = "13px";
  when.style.fontFamily = "ui-monospace, 'SF Mono', Menlo, monospace";
  const dateText = Number.isFinite(expiresAt) && expiresAt > 0
    ? new Date(expiresAt * 1000).toLocaleDateString()
    : "-";
  when.textContent = `${i18n.t("beta.expired.expiredOn")}: ${dateText}`;

  const cta = document.createElement("a");
  cta.href = RELEASES_URL;
  cta.target = "_blank";
  cta.rel = "noopener";
  cta.textContent = i18n.t("beta.expired.cta");
  Object.assign(cta.style, {
    marginTop: "6px",
    background: "#38bdf8",
    color: "#04121c",
    fontWeight: "700",
    fontSize: "15px",
    padding: "12px 22px",
    borderRadius: "10px",
    textDecoration: "none",
  } as CSSStyleDeclaration);

  const url = document.createElement("p");
  url.textContent = RELEASES_URL;
  url.style.margin = "0";
  url.style.color = "#6b7688";
  url.style.fontSize = "12px";
  url.style.fontFamily = "ui-monospace, 'SF Mono', Menlo, monospace";
  url.style.wordBreak = "break-all";

  root.append(brand, title, body, when, cta, url);

  document.body.replaceChildren(root);
}
