import { describe, expect, test } from "bun:test";
import { planView, type PlanStatus } from "../../src/planPanel";

const free: PlanStatus = { paid: false, source: null, paid_until: null, remove_after: null, can_buy: true, can_manage: false };

describe("planView", () => {
  test("says nothing while nothing is sold", () => {
    expect(planView({ ...free, can_buy: false })).toBeNull();
  });

  test("offers to buy on a free plan", () => {
    expect(planView(free)).toEqual({ line: "free", removeAfter: null, buy: true, buyYearly: false, manage: false });
  });

  test("offers a year only where the server sells one, and only to someone who can buy", () => {
    expect(planView({ ...free, can_buy_yearly: true })).toMatchObject({ buy: true, buyYearly: true });
    expect(planView({ ...free, can_buy: false, can_manage: true, can_buy_yearly: true })).toMatchObject({ buyYearly: false });
  });

  test("shows a paid plan with its door to the portal", () => {
    expect(planView({ ...free, paid: true, source: "stripe", can_buy: false, can_manage: true })).toMatchObject({ line: "paid", buy: false, manage: true });
  });

  test("shows a plan given by hand even when nothing is sold", () => {
    expect(planView({ ...free, paid: true, source: "granted", can_buy: false })).toMatchObject({ line: "granted" });
  });

  test("says when the files go after a plan has ended", () => {
    expect(planView({ ...free, paid_until: 1, remove_after: 2, can_manage: true })).toEqual({ line: "lapsed", removeAfter: 2, buy: true, buyYearly: false, manage: true });
  });
});
