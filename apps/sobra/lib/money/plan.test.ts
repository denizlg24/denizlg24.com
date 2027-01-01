import { expect, test } from "bun:test";
import { projection, schedule, spendingPlan } from "./plan";
import type { Rule } from "./recurring";
import { shopBriefs } from "./shops";

test("reserves bills separately from everyday spending and income", () => {
  const sums = {
    spentMinor: 3000,
    leftMinor: 7000,
    billsMinor: 7200,
    forecastMinor: 10701,
  };
  expect(spendingPlan(sums, true, 6700, 3800, 2)).toEqual({
    afterBillsMinor: -200,
    expectedIncomeMinor: 3800,
    everydayMinor: 501,
    projectedNetMinor: -201,
    billCount: 2,
  });
  expect(spendingPlan(sums, false, 0, 0, 2).afterBillsMinor).toBeNull();
});
test("projection books late bills once, jumps on due dates and reconciles across months", () => {
  const at = projection("2026-12-30", "2027-01-02", 3000, 500, [
    { date: "2026-12-29", amountMinor: 200 },
    { date: "2027-01-01", amountMinor: 7000 },
  ]);
  expect(
    [
      "2026-12-29",
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ].map(at),
  ).toEqual([null, 3000, 3367, 10533, 10700, null]);
});
test("calendar distinguishes missed and late charges and uses actual receipts", () => {
  const rule: Rule = {
    id: "test",
    direction: "out",
    currency: "EUR",
    name: "Test",
    cadence: "monthly",
    amountMinor: 100,
    anchorDate: "2026-12-01",
    endDate: null,
    shopKey: null,
  };
  const slots = schedule(
    ["2026-11-01", "2026-12-01", "2026-12-22", "2026-12-23", "2026-12-24"].map(
      (date) => ({ date, rule, paid: null }),
    ),
    "2026-12-01",
    "2026-12-23",
  );
  expect(slots.map((s) => s.status)).toEqual([
    "unmatched",
    "late",
    "due",
    "expected",
  ]);
  const paid = {
    id: "receipt",
    date: "2026-12-10",
    amountMinor: 120,
    accountId: "1",
    currency: "EUR",
    shopKey: "x",
    shop: "Test",
  };
  expect(
    schedule(
      [{ date: paid.date, rule: { ...rule, direction: "in" }, paid }],
      "2026-12-01",
      paid.date,
    )[0],
  ).toMatchObject({ amountMinor: 120, paymentId: paid.id, status: "received" });
});
test("shop brief ignores bills, refunds, old and unclassified purchases", () => {
  const p = {
    id: "one",
    shop: "Grocer",
    categoryId: "food",
    bill: false,
    spentMinor: 300,
    date: "2026-12-23",
  };
  const list = shopBriefs(
    [
      p,
      { ...p, categoryId: null },
      { ...p, bill: true },
      { ...p, spentMinor: -100 },
      { ...p, date: "2025-01-01" },
    ],
    [],
    p.date,
    "EUR",
    0,
  );
  expect(list).toHaveLength(1);
  expect(list[0]?.body).toContain("Last purchase €3.00");
});
