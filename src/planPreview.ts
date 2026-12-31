// planPreview.ts — development builds only: a list at the end of Settings → Account that shows the plan rows as
// someone else would see them, without logging out. Asks no server and changes no plan.

import { previewPlan, type PlanStatus } from "./planPanel";

const none: PlanStatus = { paid: false, source: null, paid_until: null, remove_after: null, can_buy: true, can_buy_yearly: true, can_manage: false };
const DAY = 24 * 60 * 60 * 1000;

export const PREVIEWS: Record<string, () => PlanStatus | null> = {
  "Plan: as it is": () => null,
  "Plan: free": () => none,
  "Plan: paid": () => ({ ...none, paid: true, source: "stripe", can_buy: false, can_manage: true }),
  "Plan: given by hand": () => ({ ...none, paid: true, source: "granted", can_buy: false }),
  "Plan: ended": () => ({ ...none, paid_until: Date.now() - DAY, remove_after: Date.now() + 29 * DAY, can_manage: true }),
};

export function addPlanPreview(section: HTMLElement): void {
  const row = document.createElement("div");
  row.className = "setting-row";
  const list = document.createElement("select");
  list.id = "dev-plan-preview";
  for (const name of Object.keys(PREVIEWS)) list.add(new Option(name));
  list.addEventListener("change", () => previewPlan(PREVIEWS[list.value]?.() ?? null));
  row.append(list);
  section.append(row);
}
