import "server-only";
import { z } from "zod";
import { relayDataset } from "./relay-datasets";
import { revenueFromParts, revenueParts } from "./revenue-parts";

export type FundamentalFrequency = "annual" | "quarterly" | "all";
export type FactPeriod = "FY" | "Q" | "YTD" | "instant" | "other";

export type FundamentalPoint = {
  end: string;
  start?: string;
  value: number;
  fy: number | null;
  fp: string | null;
  form: string;
  unit: string;
  period: FactPeriod;
};

/**
 * The relay keeps these tags after a company stops using them
 * (apps/markets-relay/src/data/alt/fundamentals/alias-tags.ts): change both.
 */
const CONCEPT_ALIASES: Record<string, string[]> = {
  revenue: [
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "Revenues",
    "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
    "SalesRevenueGoodsNet",
    "RevenuesNetOfInterestExpense",
    "Revenue",
  ],
  costofrevenue: [
    "CostOfRevenue",
    "CostOfGoodsAndServicesSold",
    "CostOfGoodsSold",
    "CostOfServices",
    "CostOfSales",
  ],
  grossprofit: ["GrossProfit", "GrossProfitLoss"],
  operatingincome: ["OperatingIncomeLoss", "ProfitLossFromOperatingActivities"],
  netincome: [
    "NetIncomeLoss",
    "ProfitLoss",
    "NetIncomeLossAvailableToCommonStockholdersBasic",
  ],
  eps: ["EarningsPerShareDiluted", "DilutedEarningsLossPerShare"],
  epsbasic: ["EarningsPerShareBasic", "BasicEarningsLossPerShare"],
  dilutedshares: [
    "WeightedAverageNumberOfDilutedSharesOutstanding",
    "AdjustedWeightedAverageShares",
  ],
  basicshares: ["WeightedAverageNumberOfSharesOutstandingBasic"],
  sharesoutstanding: [
    "EntityCommonStockSharesOutstanding",
    "CommonStockSharesOutstanding",
  ],
  operatingcashflow: [
    "NetCashProvidedByUsedInOperatingActivities",
    "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
    "CashFlowsFromUsedInOperatingActivities",
  ],
  capex: [
    "PaymentsToAcquirePropertyPlantAndEquipment",
    "PaymentsToAcquireProductiveAssets",
    "PaymentsForCapitalImprovements",
  ],
  depreciation: [
    "DepreciationDepletionAndAmortization",
    "DepreciationAndAmortization",
    "DepreciationAmortizationAndAccretionNet",
  ],
  sharebasedcompensation: [
    "ShareBasedCompensation",
    "AllocatedShareBasedCompensationExpense",
  ],
  rnd: [
    "ResearchAndDevelopmentExpense",
    "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
  ],
  sga: ["SellingGeneralAndAdministrativeExpense"],
  interestexpense: [
    "InterestExpense",
    "InterestExpenseNonoperating",
    "InterestExpenseDebt",
  ],
  incometax: ["IncomeTaxExpenseBenefit"],
  dividendspaid: ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"],
  buybacks: ["PaymentsForRepurchaseOfCommonStock"],
  cash: [
    "CashAndCashEquivalentsAtCarryingValue",
    "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
    "CashAndCashEquivalents",
  ],
  assets: ["Assets"],
  currentassets: ["AssetsCurrent", "CurrentAssets"],
  liabilities: ["Liabilities"],
  currentliabilities: ["LiabilitiesCurrent", "CurrentLiabilities"],
  equity: [
    "StockholdersEquity",
    "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
    "Equity",
  ],
  longtermdebt: [
    "LongTermDebt",
    "LongTermDebtNoncurrent",
    "LongTermDebtAndCapitalLeaseObligations",
    "NoncurrentBorrowings",
  ],
  inventory: ["InventoryNet", "Inventories"],
  receivables: [
    "AccountsReceivableNetCurrent",
    "TradeAndOtherCurrentReceivables",
  ],
};

export const conceptAliasNames = Object.keys(CONCEPT_ALIASES);

const normalizeConcept = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]/g, "");

const aliasTags = (name: string) =>
  CONCEPT_ALIASES[normalizeConcept(name)] ?? [name];

const isRevenue = (concept: string) => normalizeConcept(concept) === "revenue";
const requestTags = (concept: string) =>
  isRevenue(concept)
    ? [...aliasTags(concept), ...revenueParts]
    : aliasTags(concept);

const dayMs = 86_400_000;

/** `[start, end, value, fiscal year, fiscal period, form]` */
const factRow = z.tuple([
  z.string().nullable(),
  z.string(),
  z.number(),
  z.number().nullable(),
  z.string().nullable(),
  z.string(),
]);
const factsSchema = z.object({
  companies: z.record(
    z.string(),
    z.object({
      name: z.string(),
      facts: z.array(
        z.object({
          tag: z.string(),
          unit: z.string(),
          rows: z.array(factRow),
        }),
      ),
    }),
  ),
  missing: z.array(z.string()),
  pending: z.array(z.string()),
});
export type TagFacts = {
  tag: string;
  unit: string;
  rows: z.infer<typeof factRow>[];
};

function classify(start: string | null, end: string): FactPeriod {
  if (!start) return "instant";
  const days = (Date.parse(end) - Date.parse(start)) / dayMs;
  if (days >= 350 && days <= 380) return "FY";
  if (days >= 80 && days <= 100) return "Q";
  if (days >= 150 && days <= 290) return "YTD";
  return "other";
}

/**
 * One entry per period across an alias's tags. The first tag that reports a
 * period wins, except for revenue, where the largest does: a landlord files
 * rents as `Revenues` beside a sliver of contract revenue, and only the
 * larger is the top line. Banks and landlords that tag no total get theirs from
 * `revenueFromParts`.
 */
export function conceptSeries(
  facts: ReadonlyMap<string, TagFacts>,
  concept: string,
): FundamentalPoint[] {
  const largest = isRevenue(concept);
  const merged = new Map<string, FundamentalPoint>();
  const reported = aliasTags(concept).flatMap((tag) => facts.get(tag) ?? []);
  for (const found of largest
    ? [...reported, ...revenueFromParts(facts)]
    : reported) {
    for (const [start, end, value, fy, fp, form] of found.rows) {
      const key = `${start ?? ""}|${end}`;
      const seen = merged.get(key);
      if (seen && !(largest && value > seen.value)) continue;
      merged.set(key, {
        end,
        ...(start ? { start } : {}),
        value,
        fy,
        fp,
        form,
        unit: found.unit,
        period: classify(start, end),
      });
    }
  }
  return [...merged.values()].sort(
    (a, b) =>
      a.end.localeCompare(b.end) ||
      (a.start ?? "").localeCompare(b.start ?? ""),
  );
}

const keepFrequency = (
  point: FundamentalPoint,
  frequency: FundamentalFrequency,
) => {
  if (frequency === "all") return true;
  if (frequency === "annual")
    return (
      point.period === "FY" || (point.period === "instant" && point.fp === "FY")
    );
  return point.period === "Q" || point.period === "instant";
};

export type FundamentalsRequest = {
  concepts: string[];
  frequency: FundamentalFrequency;
  since?: number;
};

export type FundamentalsBatch = {
  companies: Record<string, Record<string, FundamentalPoint[]>>;
  /** Not an SEC registrant, or not read before `until`. */
  missing: string[];
};

/**
 * Facts for any number of symbols in one relay read. Companies the relay has
 * never seen are read from the SEC while it answers; the ones it did not get
 * to are asked for again until `until`.
 */
export async function loadFundamentals(
  symbols: string[],
  request: FundamentalsRequest,
  until: number,
  progress?: (done: number, total: number) => void,
): Promise<FundamentalsBatch> {
  const tags = [...new Set(request.concepts.flatMap(requestTags))].filter(
    (tag) => /^[A-Za-z0-9_]{2,200}$/.test(tag),
  );
  const result: FundamentalsBatch = { companies: {}, missing: [] };
  let wanted = symbols;
  while (wanted.length && tags.length) {
    const { data } = await relayDataset(
      "sec.facts",
      {
        symbols: wanted.join(","),
        tags: tags.join(","),
        since: request.since,
      },
      factsSchema,
    );
    for (const [symbol, company] of Object.entries(data.companies)) {
      const facts = new Map(company.facts.map((item) => [item.tag, item]));
      result.companies[symbol] = Object.fromEntries(
        request.concepts.map((concept) => [
          concept,
          conceptSeries(facts, concept).filter((point) =>
            keepFrequency(point, request.frequency),
          ),
        ]),
      );
    }
    result.missing.push(...data.missing);
    const stuck = data.pending.length >= wanted.length;
    wanted = data.pending;
    progress?.(symbols.length - wanted.length, symbols.length);
    if (stuck || Date.now() > until) break;
  }
  result.missing.push(...(tags.length ? wanted : symbols));
  return result;
}
