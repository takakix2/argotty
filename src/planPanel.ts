// planPanel.ts — Settings → Account: the plan of the space and the two doors to Stripe.
// Paying and cancelling happen in the default browser; this window only asks the server what the plan is,
// when it is opened and each time it comes back to the front. A server that sells nothing (`can_buy` and
// `can_manage` false) and a free plan leave the rows hidden.

import { invoke } from "@tauri-apps/api/core";
import { SYNC_URL } from "./cloudSync";
import { i18n } from "./i18n";
import { tellPlan } from "./pluginPass";
import { askSpaceSync } from "./spaceAsk";
import { SPACE_ON } from "./spaceGate";

/** `GET /v1/plan` (the sync server). */
export type PlanStatus = {
  paid: boolean;
  source: "stripe" | "granted" | null;
  paid_until: number | null;
  /** After a plan has ended: when the server removes what only a paid space may hold. */
  remove_after: number | null;
  can_buy: boolean;
  /** Missing from a server that sells months only. */
  can_buy_yearly?: boolean;
  can_manage: boolean;
};

export type PlanView = { line: "free" | "paid" | "granted" | "lapsed"; removeAfter: number | null; buy: boolean; buyYearly: boolean; manage: boolean };

/** What the rows show, or null when there is nothing to say (nothing is sold and nothing is paid). */
export function planView(s: PlanStatus): PlanView | null {
  if (!s.paid && !s.can_buy && !s.can_manage && s.remove_after === null) return null;
  const line = s.source === "granted" ? "granted" : s.paid ? "paid" : s.remove_after !== null ? "lapsed" : "free";
  return { line, removeAfter: line === "lapsed" ? s.remove_after : null, buy: s.can_buy, buyYearly: s.can_buy && s.can_buy_yearly === true, manage: s.can_manage };
}

const el = <T extends HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

type Token = () => Promise<string | null>;
let token: Token | null = null;
let shownPaid: boolean | null = null;
/** Whether the plan was bought (Stripe), so that deleting the account ends it. */
let bought = false;
export const planIsBought = (): boolean => bought;

async function request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T | null> {
  const bearer = await token?.();
  if (!bearer) return null;
  try {
    const res = await fetch(`${SYNC_URL}${path}`, {
      method,
      headers: { Authorization: `Bearer ${bearer}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

function render(view: PlanView | null): void {
  const group = el("account-plan");
  if (!group) return;
  group.hidden = view === null;
  if (!view) return;
  const line = el("account-plan-status");
  if (line) {
    // Keys spelled out: the dictionary test counts a built key as one nobody reads.
    if (view.line === "paid" || view.line === "granted") line.textContent = i18n.t("settings.account.plan_paid");
    else if (view.line === "lapsed" && view.removeAfter !== null) {
      const date = new Date(view.removeAfter).toLocaleDateString(i18n.getActiveLanguage(), { dateStyle: "long" });
      line.textContent = i18n.t("settings.account.plan_lapsed", { date });
    } else line.textContent = i18n.t("settings.account.plan_free");
  }
  const toggle = el("btn-account-offer");
  if (toggle) toggle.hidden = !view.buy;
  if (!view.buy) setOffer(false);
  const yearly = el("btn-account-buy-yearly");
  if (yearly) yearly.hidden = !view.buyYearly;
  const manage = el("btn-account-manage");
  if (manage) manage.hidden = !view.manage;
}

/** Development builds only (`planPreview.ts`): shown instead of the account's own plan. */
let preview: PlanStatus | null = null;
export function previewPlan(status: PlanStatus | null): void {
  preview = status;
  void refreshPlan();
}

export async function refreshPlan(): Promise<void> {
  if (preview) return render(planView(preview));
  const status = await request<PlanStatus>("GET", "/v1/plan");
  if (!status) return render(null);
  render(planView(status));
  bought = status.source === "stripe";
  tellPlan(status.paid);
  // Paid since this window last looked: carry what the space may now hold.
  if (SPACE_ON && shownPaid === false && status.paid) void askSpaceSync();
  shownPaid = status.paid;
}

/** Signed out: the next person's plan is not this one's. */
export function forgetPlan(): void {
  shownPaid = null;
  bought = false;
  showError(false);
  setOffer(false);
  render(preview && planView(preview));
  tellPlan(false);
}

function showError(on: boolean): void {
  const row = el("account-plan-error");
  if (row) row.hidden = !on;
}

/** The comparison and the button to pay stay folded until asked for. */
function setOffer(open: boolean): void {
  const offer = el("account-offer");
  if (offer) offer.hidden = !open;
  el("btn-account-offer")?.setAttribute("aria-expanded", String(open));
}

async function open(path: "/v1/billing/checkout" | "/v1/billing/portal", interval?: "month" | "year"): Promise<void> {
  if (preview) return; // nothing is bought from a preview
  const answer = await request<{ url: string }>("POST", path, { lang: i18n.getActiveLanguage(), interval });
  let opened = false;
  if (answer) opened = await invoke("open_link", { url: answer.url }).then(() => true, () => false);
  else await refreshPlan(); // it may have changed meanwhile (already paid)
  showError(!opened);
}

export function initPlanPanel(idToken: Token): void {
  token = idToken;
  for (const [id, path, interval] of [
    ["btn-account-buy", "/v1/billing/checkout", "month"],
    ["btn-account-buy-yearly", "/v1/billing/checkout", "year"],
    ["btn-account-manage", "/v1/billing/portal", undefined],
  ] as const) {
    const button = el<HTMLButtonElement>(id);
    button?.addEventListener("click", () => {
      button.disabled = true;
      showError(false);
      void open(path, interval)
        .catch(console.error)
        .finally(() => (button.disabled = false));
    });
  }
  el("btn-account-offer")?.addEventListener("click", () => setOffer(el("account-offer")?.hidden === true));
  window.addEventListener("focus", () => {
    if (shownPaid !== null) void refreshPlan();
  });
}
