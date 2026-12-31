import { expect, test } from "bun:test";
import { marginRows } from "./margin";

const byMonth = (rows: ReturnType<typeof marginRows>, month: string) =>
  rows.filter((row) => row.month.startsWith(month));

test("debt and both free credit balances are converted from millions to billions", () => {
  const rows = marginRows([
    ["2026-10", 1_100_000, 200_000, 150_000],
    ["2026-09", 1_050_500, 210_000, 140_500],
  ]);
  expect(rows).toHaveLength(2);
  const [october] = byMonth(rows, "2026-10");
  expect(october?.debt).toBeCloseTo(1100, 6);
  expect(october?.credit).toBeCloseTo(350, 6);
  const [september] = byMonth(rows, "2026-09");
  expect(september?.debt).toBeCloseTo(1050.5, 6);
  expect(september?.credit).toBeCloseTo(350.5, 6);
});

test("a header row is not a month", () => {
  const rows = marginRows([
    ["Year-Month", "Debit Balances", "Free Credit Cash", "Free Credit Margin"],
    ["2026-10", 1_100_000, 200_000, 150_000],
  ]);
  expect(rows).toHaveLength(1);
});

test("an empty sheet has no months", () => {
  expect(marginRows([])).toEqual([]);
});
