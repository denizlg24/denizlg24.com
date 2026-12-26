import "server-only";
import { randomUUID } from "node:crypto";
import { tool } from "ai";
import { z } from "zod";
import { type Identity, readWorkspace } from "@/lib/db";
import { members } from "@/lib/market";
import type { Workspace } from "@/lib/models";
import {
  activeUniverseOf,
  applyUniverse,
  defaultUniverseFilter,
  defaultUniverseName,
  describeFilter,
  europeSectorFunds,
  type FilterMetric,
  filterFields,
  filterMetrics,
  fromAverage50,
  fromAverage200,
  fromHigh,
  fundamentalKeys,
  invertedRange,
  performanceOf,
  performanceWindows,
  rangePosition,
  regions,
  type StockRow,
  searchStocks,
  sectorFunds,
  summarize,
  type UniverseFilter,
  universeFilterSchema,
} from "@/lib/universe";
import { universeSnapshot } from "@/lib/universe-data";
import { universeKeys } from "@/lib/universes";
import { attempt, round, ticker } from "./shared";
import { changed, write } from "./workspace-tools";

const MAX_UNIVERSES = 20;
const MAX_GROUPS = 40;

const bounds = z
  .object({ min: z.number().nullish(), max: z.number().nullish() })
  .optional();
const names = (max: number) =>
  z.array(z.string().trim().min(1).max(80)).max(max).optional();
/** Written out rather than derived: a partial of the saved schema would fill in its defaults. */
const filterInput = z.object({
  region: z
    .enum(regions)
    .optional()
    .describe(
      "us, europe or all. European stocks have no SEC ratios, so a bound on any of those removes them",
    ),
  marketCap: bounds.describe("USD, e.g. { min: 2000000000 }"),
  price: bounds.describe("USD"),
  averageVolume: bounds.describe("Shares a day, three-month average"),
  relativeVolume: bounds.describe(
    "Today's volume over the average; 2 = double",
  ),
  change: bounds.describe("Day change in percent"),
  trailingPE: bounds,
  forwardPE: bounds,
  priceToBook: bounds,
  dividendYield: bounds.describe("Percent; 3 = 3%"),
  revenueGrowth: bounds.describe(
    "Revenue growth, percent; TTM from SEC filings",
  ),
  revenueCagr3y: bounds.describe(
    "3Y revenue growth, percent; TTM from SEC filings",
  ),
  epsGrowth: bounds.describe("EPS growth, percent; TTM from SEC filings"),
  grossMargin: bounds.describe("Gross margin, percent; TTM from SEC filings"),
  operatingMargin: bounds.describe(
    "Operating margin, percent; TTM from SEC filings",
  ),
  netMargin: bounds.describe("Net margin, percent; TTM from SEC filings"),
  fcfMargin: bounds.describe("FCF margin, percent; TTM from SEC filings"),
  fcfYield: bounds.describe("FCF yield, percent; TTM from SEC filings"),
  priceToSales: bounds.describe("Price to sales, times; TTM from SEC filings"),
  returnOnEquity: bounds.describe(
    "Return on equity, percent; TTM from SEC filings",
  ),
  returnOnCapital: bounds.describe(
    "Return on capital, percent; TTM from SEC filings",
  ),
  debtToEquity: bounds.describe("Debt to equity, times; TTM from SEC filings"),
  currentRatio: bounds.describe("Current ratio, times; TTM from SEC filings"),
  shareCountChange: bounds.describe(
    "Share count change, percent; TTM from SEC filings",
  ),
  sectors: names(20).describe(
    `Yahoo sectors: ${Object.keys(sectorFunds).join(", ")}`,
  ),
  industries: names(60).describe("Yahoo industries, e.g. Semiconductors"),
  exchanges: names(10),
  include: z
    .array(ticker)
    .max(200)
    .optional()
    .describe("Tickers kept whatever the criteria say"),
  exclude: z.array(ticker).max(200).optional().describe("Tickers never kept"),
});
type FilterInput = z.infer<typeof filterInput>;

/** Fields given replace the base's; a bound given alone clears the other side. */
function mergeFilter(base: UniverseFilter, input: FilterInput) {
  const given = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
  const next = universeFilterSchema.parse({ ...base, ...normalise(given) });
  const wrong = invertedRange(next);
  if (wrong)
    throw new Error(`${wrong.label}: the minimum is above the maximum.`);
  return next;
}
const normalise = (input: Record<string, FilterInput[keyof FilterInput]>) =>
  Object.fromEntries(
    Object.entries(input).map(([key, value]) => [
      key,
      value && typeof value === "object" && !Array.isArray(value)
        ? { min: value.min ?? null, max: value.max ?? null }
        : value,
    ]),
  );

/** Sector, industry and exchange names in the snapshot's own spelling; an unknown one is an error, not an empty result. */
function matchNames(filter: UniverseFilter, rows: StockRow[]): UniverseFilter {
  const resolve = (
    wanted: string[],
    read: (row: StockRow) => string | null,
    label: string,
  ) => {
    if (!wanted.length) return wanted;
    const known = new Map(
      rows.flatMap((row) => {
        const value = read(row);
        return value ? [[value.toLowerCase(), value] as const] : [];
      }),
    );
    return wanted.map((name) => {
      const hit = known.get(name.toLowerCase());
      if (hit) return hit;
      const near = [...known.values()]
        .filter((value) => value.toLowerCase().includes(name.toLowerCase()))
        .slice(0, 6);
      throw new Error(
        `No ${label} named "${name}".${near.length ? ` Close: ${near.join(", ")}.` : ""}`,
      );
    });
  };
  return {
    ...filter,
    sectors: resolve(filter.sectors, (row) => row.sector, "sector"),
    industries: resolve(filter.industries, (row) => row.industry, "industry"),
    exchanges: resolve(filter.exchanges, (row) => row.exchange, "exchange"),
  };
}

function findUniverse(workspace: Workspace, ref: string) {
  const key = ref.trim().toLowerCase();
  return (
    workspace.universes.find((item) => item.id === ref.trim()) ??
    workspace.universes.find((item) => item.name.toLowerCase() === key)
  );
}
const missing = (ref: string) =>
  new Error(`No saved universe "${ref}". Call listUniverses for their names.`);
const isDefault = (ref: string) =>
  ["default", defaultUniverseName.toLowerCase()].includes(
    ref.trim().toLowerCase(),
  );

function chooseUniverse(workspace: Workspace, ref: string | undefined) {
  if (!ref) return activeUniverseOf(workspace);
  if (ref.trim().toLowerCase() === "all")
    return {
      id: null,
      name: "All stocks covered",
      filter: universeFilterSchema.parse({ region: "all" }),
    };
  if (isDefault(ref))
    return {
      id: null,
      name: defaultUniverseName,
      filter: defaultUniverseFilter,
    };
  const found = findUniverse(workspace, ref);
  if (!found) throw missing(ref);
  return found;
}

const criteria = (filter: UniverseFilter) =>
  describeFilter(filter).map((part) => part.text);

const metricKeys: FilterMetric[] = filterFields.map((field) => field.key);
const sortKeys = [
  "marketCap",
  "price",
  "averageVolume",
  "relativeVolume",
  "change",
  "trailingPE",
  "forwardPE",
  "priceToBook",
  "dividendYield",
  ...fundamentalKeys,
  "volume",
  "rangePosition",
  "1W",
  "1M",
  "3M",
  "6M",
  "YTD",
  "1Y",
] as const;
const readSort = (row: StockRow, key: (typeof sortKeys)[number]) => {
  if (key === "volume") return row.volume;
  if (key === "rangePosition") return rangePosition(row);
  const metric = metricKeys.find((item) => item === key);
  if (metric) return filterMetrics[metric](row);
  const window = performanceWindows.find((item) => item === key);
  return window ? performanceOf(row, window) : null;
};

const performanceView = (row: StockRow) =>
  Object.fromEntries(
    performanceWindows.map((window) => [
      window,
      round(performanceOf(row, window)),
    ]),
  );
const stockView = (row: StockRow) => ({
  symbol: row.symbol,
  name: row.name,
  sector: row.sector,
  industry: row.industry,
  exchange: row.exchange,
  price: round(row.price),
  currency: row.currency ?? "USD",
  marketCap: row.marketCap,
  volume: row.volume,
  relativeVolume: round(filterMetrics.relativeVolume(row)),
  trailingPE: round(row.trailingPE),
  forwardPE: round(row.forwardPE),
  priceToBook: round(row.priceToBook),
  dividendYield: round(row.dividendYield),
  earnings: row.earnings,
  fromHigh52: round(fromHigh(row)),
  vsAverage50: round(fromAverage50(row)),
  vsAverage200: round(fromAverage200(row)),
  performance: performanceView(row),
  fundamentals: row.fundamentals
    ? Object.fromEntries(
        fundamentalKeys.map((key) => [
          key,
          round(row.fundamentals?.[key] ?? null),
        ]),
      )
    : null,
});

const universeRef = z
  .string()
  .max(60)
  .optional()
  .describe(
    "Saved universe name or id, 'default', or 'all' for every stock covered. Omit for the active one",
  );
const method =
  "Cap-weighted at the start of each window, worked back from today's market caps over today's members, so survivorship flatters longer windows.";

const load = async (userId: string, ref: string | undefined) => {
  const [record, snapshot] = await Promise.all([
    readWorkspace(userId),
    universeSnapshot(),
  ]);
  const universe = chooseUniverse(record.data, ref);
  const provenance = {
    source: snapshot.source,
    asOf: snapshot.asOf,
    fetchedAt: new Date(snapshot.fetchedAt).toISOString(),
    stale: snapshot.stale,
    marketCapCurrency: "USD",
    coverage: `${snapshot.data.rows.length} US-listed${snapshot.data.europe ? " and European" : ""} stocks with a market cap of at least $${snapshot.data.minMarketCap}`,
  };
  return { universe, rows: snapshot.data.rows, provenance };
};

export const screenShape = {
  universe: universeRef,
  index: z
    .enum(universeKeys)
    .optional()
    .describe(
      'Only members of this list, e.g. "S&P 500"; replaces universe and its size limit',
    ),
  filter: filterInput.default({}),
  query: z
    .string()
    .max(80)
    .optional()
    .describe("Ticker or company name contains"),
  sort: z
    .object({
      by: z.enum(sortKeys),
      direction: z.enum(["asc", "desc"]).default("desc"),
    })
    .default({ by: "marketCap", direction: "desc" }),
};
const screenSchema = z.object(screenShape);

/** The stocks a screen keeps, ranked; ones without the sort figure are counted, not listed. */
export async function runScreen(
  userId: string,
  {
    universe: ref,
    index,
    filter: input,
    query,
    sort,
  }: z.infer<typeof screenSchema>,
) {
  const { universe, rows, provenance } = await load(
    userId,
    index ? "all" : ref,
  );
  const listed = index
    ? new Set(members(index).map((item) => item.symbol))
    : null;
  const pool = listed ? rows.filter((row) => listed.has(row.symbol)) : rows;
  const filter = matchNames(mergeFilter(universe.filter, input), rows);
  const found = searchStocks(applyUniverse(pool, filter), query ?? "");
  const factor = sort.direction === "asc" ? 1 : -1;
  const ranked = found
    .flatMap((row) => {
      const value = readSort(row, sort.by);
      return value == null ? [] : [{ row, value }];
    })
    .sort((a, b) => (a.value - b.value) * factor);
  /** Fields the screen bounds, with how many candidates do not report them. */
  const unreported = Object.fromEntries(
    metricKeys.flatMap((key) => {
      const { min, max } = filter[key];
      if (min == null && max == null) return [];
      const count = pool.filter(
        (row) => filterMetrics[key](row) == null,
      ).length;
      return count ? [[key, count] as const] : [];
    }),
  );
  return {
    universe: index ?? universe.name,
    criteria: criteria(filter),
    candidates: pool.length,
    unreported,
    matched: found.length,
    withoutSortValue: found.length - ranked.length,
    rows: ranked.map((item) => item.row),
    provenance,
  };
}

export function universeTools({ user }: { user: Identity }) {
  const userId = user.id;
  return {
    screenUniverse: tool({
      description:
        "Screen US-listed and European stocks by region, size, price, volume, valuation, yield, growth, margins, returns on capital, leverage, day change, sector, industry or exchange, on top of one of the user's universes (default: the active one). Fields you give replace the universe's own. Pass index for an index's members (e.g. S&P 500). To show the user a list, call createTable with the same screen instead of reading rows here and retyping them. Returns the match count and up to 50 rows with valuation and 1D to 1Y returns in percent. A row without the figure a bound needs is left out. Fundamentals are trailing-twelve-month ratios computed from SEC filings; null means the company does not report the figure in a usable form.",
      inputSchema: z.object({
        ...screenShape,
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: ({ limit, ...input }) =>
        attempt(async () => {
          const { rows, provenance, ...result } = await runScreen(
            userId,
            input,
          );
          return {
            ...result,
            shown: Math.min(limit, rows.length),
            stocks: rows.slice(0, limit).map(stockView),
            ...provenance,
          };
        }, "The screen could not be run."),
    }),
    getSectorPerformance: tool({
      description:
        "Sector or industry returns over 1D, 1W, 1M, 3M, 6M, YTD and 1Y for one of the user's universes, with market cap, stock count, advancers, decliners and relative volume. Pass sector to see its industries, and constituents to list the largest stocks in each group returned (use it with a single sector or industry). State that returns are cap-weighted over today's members.",
      inputSchema: z.object({
        by: z.enum(["sector", "industry"]).default("sector"),
        sector: z.string().max(60).optional().describe("Only this sector"),
        industry: z.string().max(80).optional().describe("Only this industry"),
        universe: universeRef,
        windows: z
          .array(z.enum(performanceWindows))
          .min(1)
          .max(performanceWindows.length)
          .default([...performanceWindows]),
        sortBy: z
          .enum(["marketCap", ...performanceWindows])
          .default("marketCap"),
        constituents: z
          .number()
          .int()
          .min(0)
          .max(20)
          .default(0)
          .describe("Largest stocks per group; at most 50 in total"),
      }),
      execute: ({
        by,
        sector,
        industry,
        universe: ref,
        windows,
        sortBy,
        constituents,
      }) =>
        attempt(async () => {
          const { universe, rows, provenance } = await load(userId, ref);
          const place = matchNames(
            {
              ...universeFilterSchema.parse({ region: "all" }),
              sectors: sector ? [sector] : [],
              industries: industry ? [industry] : [],
            },
            rows,
          );
          const members = applyUniverse(
            applyUniverse(rows, universe.filter),
            place,
          );
          const field = industry ? "industry" : by;
          const funds =
            universe.filter.region === "europe"
              ? europeSectorFunds
              : sectorFunds;
          const groups = summarize(members, field);
          if (sortBy !== "marketCap")
            groups.sort(
              (a, b) =>
                (b.performance[sortBy] ?? Number.NEGATIVE_INFINITY) -
                (a.performance[sortBy] ?? Number.NEGATIVE_INFINITY),
            );
          const shown = groups.slice(0, MAX_GROUPS);
          const each = Math.min(
            constituents,
            Math.max(1, Math.floor(50 / Math.max(1, shown.length))),
          );
          return {
            universe: universe.name,
            by: field,
            groupsMatched: groups.length,
            groups: shown.map((group) => ({
              name: group.name,
              stocks: group.count,
              marketCap: Math.round(group.marketCap),
              advancers: group.advancers,
              decliners: group.decliners,
              volume: Math.round(group.volume),
              relativeVolume: round(group.relativeVolume),
              returnsPercent: Object.fromEntries(
                windows.map((window) => [
                  window,
                  round(group.performance[window]),
                ]),
              ),
              ...(field === "sector" && funds[group.name]
                ? { chartFund: funds[group.name] }
                : {}),
              ...(constituents
                ? {
                    largest: members
                      .filter((row) => row[field] === group.name)
                      .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
                      .slice(0, each)
                      .map((row) => ({
                        symbol: row.symbol,
                        name: row.name,
                        marketCap: row.marketCap,
                        returnsPercent: Object.fromEntries(
                          windows.map((window) => [
                            window,
                            round(performanceOf(row, window)),
                          ]),
                        ),
                      })),
                  }
                : {}),
            })),
            method,
            ...provenance,
          };
        }, "Sector performance is unavailable."),
    }),
    listUniverses: tool({
      description:
        "The user's saved stock universes (what Markets & sectors and the screener show), their criteria, how many stocks each keeps and which one is active.",
      inputSchema: z.object({}),
      execute: () =>
        attempt(async () => {
          const { data } = await readWorkspace(userId);
          const snapshot = await universeSnapshot().catch(() => null);
          const active = activeUniverseOf(data);
          const view = (
            id: string | null,
            name: string,
            filter: UniverseFilter,
          ) => ({
            id,
            name,
            active: active.id === id,
            criteria: criteria(filter),
            stocks: snapshot
              ? applyUniverse(snapshot.data.rows, filter).length
              : null,
          });
          return {
            universes: [
              view(null, defaultUniverseName, defaultUniverseFilter),
              ...data.universes.map((item) =>
                view(item.id, item.name, item.filter),
              ),
            ],
            ...(snapshot
              ? { source: snapshot.source, asOf: snapshot.asOf }
              : { note: "Stock counts are unavailable right now." }),
          };
        }, "The universes could not be read."),
    }),
    saveUniverse: tool({
      description:
        "Create a stock universe, or change the one with that name or id. Fields you give replace those fields and the rest stay as they were; a new one starts empty unless startFrom names another. Pass an empty list, or { min: null, max: null }, to clear a field. It becomes the active universe unless activate is false.",
      inputSchema: z.object({
        id: z.uuid().optional().describe("Update this one, e.g. to rename it"),
        name: z.string().trim().min(1).max(60),
        filter: filterInput,
        startFrom: universeRef.describe(
          "For a new universe: copy this one's criteria first",
        ),
        activate: z.boolean().default(true),
      }),
      execute: ({ id, name, filter: input, startFrom, activate }) =>
        attempt(async () => {
          const names =
            input.sectors?.length ||
            input.industries?.length ||
            input.exchanges?.length;
          const snapshot = names ? await universeSnapshot() : null;
          return write(userId, (workspace) => {
            const prior = findUniverse(workspace, id ?? name);
            if (id && !prior) throw missing(id);
            if (isDefault(name))
              throw new Error("That name belongs to the default universe.");
            const clash = findUniverse(workspace, name);
            if (clash && clash.id !== prior?.id)
              throw new Error(`A universe named "${name}" already exists.`);
            if (!prior && workspace.universes.length >= MAX_UNIVERSES)
              throw new Error(
                `At most ${MAX_UNIVERSES} universes are allowed.`,
              );
            const base =
              prior?.filter ??
              (startFrom
                ? chooseUniverse(workspace, startFrom).filter
                : universeFilterSchema.parse({}));
            const merged = mergeFilter(base, input);
            const universe = {
              id: prior?.id ?? randomUUID(),
              name,
              filter: snapshot
                ? matchNames(merged, snapshot.data.rows)
                : merged,
            };
            return [
              {
                ...workspace,
                universes: prior
                  ? workspace.universes.map((item) =>
                      item.id === prior.id ? universe : item,
                    )
                  : [...workspace.universes, universe],
                activeUniverse: activate
                  ? universe.id
                  : workspace.activeUniverse,
              },
              changed(`${prior ? "Updated" : "Saved"} universe ${name}`, {
                universe: {
                  id: universe.id,
                  name,
                  criteria: criteria(universe.filter),
                },
                active: activate || workspace.activeUniverse === universe.id,
              }),
            ];
          });
        }, "The universe could not be saved."),
    }),
    setActiveUniverse: tool({
      description:
        "Choose which saved universe Markets & sectors and the screener use, by name or id; 'default' goes back to US and European stocks over $2B.",
      inputSchema: z.object({ universe: z.string().trim().min(1).max(60) }),
      execute: ({ universe: ref }) =>
        attempt(
          () =>
            write(userId, (workspace) => {
              const found = isDefault(ref)
                ? null
                : findUniverse(workspace, ref);
              if (found === undefined) throw missing(ref);
              const name = found?.name ?? defaultUniverseName;
              return [
                { ...workspace, activeUniverse: found?.id ?? null },
                changed(`Using universe ${name}`, { active: name }),
              ];
            }),
          "The universe could not be changed.",
        ),
    }),
    deleteUniverse: tool({
      description:
        "Delete a saved universe by name or id. If it was active, the default takes its place.",
      inputSchema: z.object({ universe: z.string().trim().min(1).max(60) }),
      execute: ({ universe: ref }) =>
        attempt(
          () =>
            write(userId, (workspace) => {
              const found = findUniverse(workspace, ref);
              if (!found) throw missing(ref);
              return [
                {
                  ...workspace,
                  universes: workspace.universes.filter(
                    (item) => item.id !== found.id,
                  ),
                  activeUniverse:
                    workspace.activeUniverse === found.id
                      ? null
                      : workspace.activeUniverse,
                },
                changed(`Deleted universe ${found.name}`, {
                  deleted: found.name,
                }),
              ];
            }),
          "The universe could not be deleted.",
        ),
    }),
  };
}
