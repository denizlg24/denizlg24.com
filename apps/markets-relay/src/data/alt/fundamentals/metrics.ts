import type { FactRow, TagFacts } from "./facts";
import { revenueFromParts, revenueParts } from "./revenue";

/**
 * Tags each figure may be reported under, best first. Revenue takes the
 * largest instead: a landlord files its rents as `Revenues` and a sliver of
 * management fees as contract revenue, and only the larger is the top line.
 */
const TAGS = {
  revenue: [
    "Revenues",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "SalesRevenueNet",
    "RevenuesNetOfInterestExpense",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
    "Revenue",
  ],
  grossProfit: ["GrossProfit"],
  operatingIncome: ["OperatingIncomeLoss", "ProfitLossFromOperatingActivities"],
  netIncome: [
    "NetIncomeLoss",
    "NetIncomeLossAvailableToCommonStockholdersBasic",
    "ProfitLoss",
  ],
  operatingCashFlow: [
    "NetCashProvidedByUsedInOperatingActivities",
    "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
    "CashFlowsFromUsedInOperatingActivities",
  ],
  capex: [
    "PaymentsToAcquirePropertyPlantAndEquipment",
    "PaymentsToAcquireProductiveAssets",
  ],
  eps: ["EarningsPerShareDiluted", "DilutedEarningsLossPerShare"],
  research: ["ResearchAndDevelopmentExpense"],
  stockCompensation: ["ShareBasedCompensation"],
  interest: ["InterestExpense", "InterestExpenseNonoperating"],
  buybacks: ["PaymentsForRepurchaseOfCommonStock"],
  dividends: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"],
  shares: ["WeightedAverageNumberOfDilutedSharesOutstanding"],
  assets: ["Assets"],
  currentAssets: ["AssetsCurrent", "CurrentAssets"],
  currentLiabilities: ["LiabilitiesCurrent", "CurrentLiabilities"],
  equity: [
    "StockholdersEquity",
    "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
    "Equity",
  ],
  cash: [
    "CashAndCashEquivalentsAtCarryingValue",
    "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    "CashAndCashEquivalents",
  ],
  longTermDebt: [
    "LongTermDebtNoncurrent",
    "LongTermDebt",
    "LongTermDebtAndCapitalLeaseObligations",
  ],
  currentDebt: ["LongTermDebtCurrent", "DebtCurrent"],
} as const satisfies Record<string, readonly string[]>;
type Figure = keyof typeof TAGS;

export const metricTags: ReadonlySet<string> = new Set([
  ...Object.values(TAGS).flat(),
  ...revenueParts,
]);

/** Ratios are percent unless named otherwise; money is in `currency`. */
export type Metrics = {
  currency: string | null;
  /** End of the last twelve months the flows cover. */
  asOf: string;
  /** TTM, or FY when the interim figures needed to roll it forward are missing. */
  basis: "TTM" | "FY";
  revenue: number | null;
  /** Latest twelve months against the twelve before. */
  revenueGrowth: number | null;
  /** Latest quarter against the same quarter a year earlier. */
  revenueGrowthQuarter: number | null;
  /** Three-year compound growth of fiscal-year revenue. */
  revenueCagr3y: number | null;
  epsGrowth: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  /** Operating margin less its value a year earlier, percentage points. */
  operatingMarginChange: number | null;
  netMargin: number | null;
  fcf: number | null;
  fcfMargin: number | null;
  netIncome: number | null;
  returnOnEquity: number | null;
  returnOnAssets: number | null;
  returnOnCapital: number | null;
  researchToRevenue: number | null;
  stockCompToRevenue: number | null;
  netDebt: number | null;
  /** Times. */
  debtToEquity: number | null;
  /** Times. */
  currentRatio: number | null;
  /** Times. */
  interestCoverage: number | null;
  shareCountChange: number | null;
  /** Buybacks and dividends, twelve months. */
  shareholderReturns: number | null;
};

const DAY = 86_400_000;
const days = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const near = (a: string, b: string, tolerance = 10) =>
  Math.abs(days(a, b)) <= tolerance;
const shift = (date: string, by: number) =>
  new Date(Date.parse(date) + by * DAY).toISOString().slice(0, 10);

type Flow = { start: string; end: string; value: number; span: number };
const flows = (rows: FactRow[]): Flow[] =>
  rows.flatMap(([start, end, value]) =>
    start ? [{ start, end, value, span: days(start, end) }] : [],
  );
const isYear = (flow: Flow) => flow.span >= 350 && flow.span <= 380;
const isQuarter = (flow: Flow) => flow.span >= 80 && flow.span <= 100;

export type Twelve = { value: number; end: string; basis: "TTM" | "FY" };

/**
 * The last twelve months: the latest fiscal year, plus the current year to
 * date, less the same stretch a year earlier.
 */
export function trailing(rows: FactRow[]): Twelve | null {
  const all = flows(rows);
  const year = all.filter(isYear).at(-1);
  if (!year) return null;
  const annual: Twelve = { value: year.value, end: year.end, basis: "FY" };
  const toDate = all
    .filter(
      (flow) =>
        flow.end > year.end &&
        near(flow.start, shift(year.end, 1)) &&
        flow.span < 300,
    )
    .at(-1);
  if (!toDate) return annual;
  const before = all.find(
    (flow) =>
      near(flow.start, year.start) &&
      Math.abs(flow.span - toDate.span) <= 10 &&
      flow.end < year.end,
  );
  return before
    ? {
        value: year.value + toDate.value - before.value,
        end: toDate.end,
        basis: "TTM",
      }
    : annual;
}

/** The twelve months ending a year before `latest`, from fiscal years and interims. */
function yearEarlier(rows: FactRow[], latest: Twelve): Twelve | null {
  const cutoff = shift(latest.end, -365 + 12);
  const earlier = trailing(rows.filter(([, end]) => end <= cutoff));
  return earlier && near(earlier.end, shift(latest.end, -365), 20)
    ? earlier
    : null;
}

const change = (now: number | null, then: number | null) =>
  now != null && then != null && then > 0 ? (now / then - 1) * 100 : null;
const share = (part: number | null, whole: number | null) =>
  part != null && whole != null && whole > 0 ? (part / whole) * 100 : null;

export function computeMetrics(facts: TagFacts[]): Metrics | null {
  const byTag = new Map(facts.map((item) => [item.tag, item]));
  const candidates = (figure: Figure) =>
    TAGS[figure].flatMap((tag) => byTag.get(tag) ?? []);

  /** The tag reported most recently; ties go to the earlier alias. */
  const pick = (figure: Figure): TagFacts | null =>
    candidates(figure).reduce<TagFacts | null>((best, item) => {
      const end = item.rows.at(-1)?.[1] ?? "";
      const bestEnd = best?.rows.at(-1)?.[1] ?? "";
      return !best || days(bestEnd, end) > 200 ? item : best;
    }, null);

  const revenueFacts = [
    ...candidates("revenue"),
    ...revenueFromParts(byTag),
  ].reduce<{
    facts: TagFacts;
    twelve: Twelve;
  } | null>((best, item) => {
    const twelve = trailing(item.rows);
    if (!twelve) return best;
    if (!best) return { facts: item, twelve };
    const gap = days(best.twelve.end, twelve.end);
    if (gap > 200) return { facts: item, twelve };
    if (gap < -200) return best;
    return twelve.value > best.twelve.value ? { facts: item, twelve } : best;
  }, null);

  const flow = (figure: Figure) => trailing(pick(figure)?.rows ?? []);
  const revenue = revenueFacts?.twelve ?? null;
  const netIncome = flow("netIncome");
  const anchor = revenue ?? netIncome;
  if (!anchor) return null;
  /** A margin only makes sense when both sides cover the same twelve months. */
  const matched = (twelve: Twelve | null) =>
    twelve && near(twelve.end, anchor.end, 20) ? twelve.value : null;
  const latest = (figure: Figure) => {
    const row = pick(figure)?.rows.at(-1);
    return row && days(row[1], anchor.end) < 200 ? row[2] : null;
  };

  const sales = revenue?.value ?? null;
  const reported = matched(flow("operatingIncome"));
  // Some foreign banks tag net revenue as both lines; that is not a 100% margin.
  const operating =
    reported != null && sales != null && sales > 0 && reported >= sales
      ? null
      : reported;
  const net = matched(netIncome);
  const cashFlow = matched(flow("operatingCashFlow"));
  const capex = matched(flow("capex"));
  // Without a capital spending line (banks, insurers) the figure means nothing.
  const fcf =
    cashFlow == null || capex == null ? null : cashFlow - Math.abs(capex);
  const interest = matched(flow("interest"));

  const revenueRows = revenueFacts?.facts.rows ?? [];
  const salesBefore = revenue ? yearEarlier(revenueRows, revenue) : null;
  const operatingRows = pick("operatingIncome")?.rows ?? [];
  const operatingNow = trailing(operatingRows);
  const operatingBefore = operatingNow
    ? yearEarlier(operatingRows, operatingNow)
    : null;
  const margin = share(operating, sales);
  const marginBefore =
    operatingBefore &&
    salesBefore &&
    near(operatingBefore.end, salesBefore.end, 20)
      ? share(operatingBefore.value, salesBefore.value)
      : null;

  const quarters = flows(revenueRows).filter(isQuarter);
  const quarter = quarters.at(-1);
  const quarterBefore = quarter
    ? quarters.find((item) => near(item.end, shift(quarter.end, -365), 12))
    : undefined;
  const years = flows(revenueRows).filter(isYear);
  const year = years.at(-1);
  const threeBefore = year
    ? years.find((item) => near(item.end, shift(year.end, -1096), 15))
    : undefined;

  const epsRows = pick("eps")?.rows ?? [];
  const eps = trailing(epsRows);
  const epsBefore = eps ? yearEarlier(epsRows, eps) : null;
  const shareRows = flows(pick("shares")?.rows ?? []).filter(isQuarter);
  const shares = shareRows.at(-1);
  const sharesBefore = shares
    ? shareRows.find((item) => near(item.end, shift(shares.end, -365), 12))
    : undefined;

  const equity = latest("equity");
  const cash = latest("cash");
  const longDebt = latest("longTermDebt");
  const debt =
    longDebt == null
      ? null
      : longDebt + Math.max(0, latest("currentDebt") ?? 0);
  const capital =
    equity == null ? null : equity + (debt ?? 0) - Math.max(0, cash ?? 0);
  const currentAssets = latest("currentAssets");
  const currentLiabilities = latest("currentLiabilities");
  const buybacks = matched(flow("buybacks"));
  const dividends = matched(flow("dividends"));

  return {
    currency: (revenueFacts?.facts ?? pick("netIncome"))?.unit ?? null,
    asOf: anchor.end,
    basis: anchor.basis,
    revenue: sales,
    revenueGrowth: change(sales, salesBefore?.value ?? null),
    revenueGrowthQuarter: change(
      quarter?.value ?? null,
      quarterBefore?.value ?? null,
    ),
    revenueCagr3y:
      year && threeBefore && threeBefore.value > 0 && year.value > 0
        ? ((year.value / threeBefore.value) ** (1 / 3) - 1) * 100
        : null,
    epsGrowth: change(eps?.value ?? null, epsBefore?.value ?? null),
    grossMargin: share(matched(flow("grossProfit")), sales),
    operatingMargin: margin,
    operatingMarginChange:
      margin != null && marginBefore != null ? margin - marginBefore : null,
    netMargin: share(net, sales),
    fcf,
    fcfMargin: share(fcf, sales),
    netIncome: net,
    returnOnEquity: share(net, equity),
    returnOnAssets: share(net, latest("assets")),
    // Taxed at the 21% federal rate: the effective rate swings on one-offs.
    returnOnCapital: share(
      operating == null ? null : operating * 0.79,
      capital,
    ),
    researchToRevenue: share(matched(flow("research")), sales),
    stockCompToRevenue: share(matched(flow("stockCompensation")), sales),
    netDebt: debt == null || cash == null ? null : debt - cash,
    debtToEquity:
      debt != null && equity != null && equity > 0 ? debt / equity : null,
    currentRatio:
      currentAssets != null && currentLiabilities
        ? currentAssets / currentLiabilities
        : null,
    interestCoverage:
      operating != null && interest != null && interest > 0
        ? operating / interest
        : null,
    shareCountChange: change(
      shares?.value ?? null,
      sharesBefore?.value ?? null,
    ),
    shareholderReturns:
      buybacks == null && dividends == null
        ? null
        : (buybacks ?? 0) + (dividends ?? 0),
  };
}
