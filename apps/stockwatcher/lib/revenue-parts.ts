import type { TagFacts } from "./sec-facts";

type FactRow = TagFacts["rows"][number];

/** The same rules as apps/markets-relay/src/data/alt/fundamentals/revenue.ts: change both. */
const days = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

const lastYear = (rows: readonly FactRow[]) =>
  rows
    .filter(([start, end]) => {
      const span = start ? days(start, end) : 0;
      return span >= 350 && span <= 380;
    })
    .at(-1);

const LEASE_INCOME = ["OperatingLeaseLeaseIncome", "LeaseIncome"];
const NET_INTEREST = "InterestIncomeExpenseNet";
const OTHER_BANK_INCOME = "NoninterestIncome";
const CASH_FLOW = "NetCashProvidedByUsedInOperatingActivities";
export const revenueParts: readonly string[] = [
  ...LEASE_INCOME,
  NET_INTEREST,
  OTHER_BANK_INCOME,
  CASH_FLOW,
];

/**
 * Top lines of filers whose income statement has no tagged total. A bank's is
 * net interest plus noninterest income, which is what JPMorgan, Capital One
 * and Morgan Stanley tag as revenue themselves. A landlord's is its lease
 * income; one smaller than operating cash flow is a sideline, so it is left out.
 */
export function revenueFromParts(
  facts: ReadonlyMap<string, TagFacts>,
): TagFacts[] {
  const found: TagFacts[] = [];
  const interest = facts.get(NET_INTEREST);
  const other = facts.get(OTHER_BANK_INCOME);
  if (interest && other && interest.unit === other.unit) {
    const period = (row: FactRow) => `${row[0]}|${row[1]}`;
    const byPeriod = new Map(other.rows.map((row) => [period(row), row[2]]));
    const rows = interest.rows.flatMap((row): FactRow[] => {
      const rest = byPeriod.get(period(row));
      return rest === undefined
        ? []
        : [[row[0], row[1], row[2] + rest, row[3], row[4], row[5]]];
    });
    if (rows.length)
      found.push({ tag: "NetRevenue", unit: interest.unit, rows });
  }
  const cash = lastYear(facts.get(CASH_FLOW)?.rows ?? []);
  for (const tag of LEASE_INCOME) {
    const lease = facts.get(tag);
    const year = lastYear(lease?.rows ?? []);
    if (lease && year && cash && year[2] >= cash[2]) found.push(lease);
  }
  return found;
}
