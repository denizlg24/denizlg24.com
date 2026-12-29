"use client";

import { Search, SlidersHorizontal } from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo } from "react";
import { Segment } from "@/components/alt/market";
import {
  Change,
  Empty,
  Failure,
  Loading,
  SortHead,
  useSort,
} from "@/components/shared";
import { Button } from "@/components/ui/button";
import { downloadCsv } from "@/lib/export";
import {
  anyFund,
  type FundFilter,
  type FundMetric,
  fundChoices,
  fundCriteria,
  fundFields,
} from "@/lib/fund-filter";
import {
  applyFunds,
  type FundRegion,
  type FundResult,
  type FundRow,
  fundKind,
  fundKinds,
  searchFunds,
} from "@/lib/funds";
import { heatScale, heatTone } from "@/lib/heat";
import { performanceWindows } from "@/lib/universe";
import { amount, cn, compact, percent } from "@/lib/utils";
import { FundFilters } from "./fund-filters";
import { UniverseSource } from "./provenance";
import { useScope } from "./universe-scope";
import { useFunds } from "./use-funds";
import { remembered } from "./use-universe";

const PAGE = 100;
const longer = performanceWindows.filter((window) => window !== "1D");
const field = (key: FundMetric) => {
  const read = fundFields.find((item) => item.key === key)?.read;
  return (row: FundRow) => read?.(row, 0) ?? null;
};
const accessors = {
  symbol: (row: FundRow) => row.symbol,
  name: (row: FundRow) => row.name,
  price: (row: FundRow) => (row.price == null ? null : row.price * row.rate),
  change: (row: FundRow) => row.change,
  turnover: (row: FundRow) => row.turnover,
  assets: (row: FundRow) => row.assets ?? null,
  expenseRatio: (row: FundRow) => row.expenseRatio,
  category: (row: FundRow) => row.category ?? null,
  family: (row: FundRow) => row.family ?? null,
  listed: (row: FundRow) => row.listed ?? null,
  dividendYield: (row: FundRow) => row.dividendYield,
  volume: (row: FundRow) => row.volume,
  averageVolume: (row: FundRow) => row.averageVolume,
  relativeVolume: field("relativeVolume"),
  average50: field("fromAverage50"),
  average200: field("fromAverage200"),
  fromHigh: field("fromHigh"),
  fromLow: field("fromLow"),
  "1W": (row: FundRow) => row.performance["1W"],
  "1M": (row: FundRow) => row.performance["1M"],
  "3M": (row: FundRow) => row.performance["3M"],
  "6M": (row: FundRow) => row.performance["6M"],
  YTD: (row: FundRow) => row.performance.YTD,
  income: (row: FundRow) => row.income ?? null,
  options: (row: FundRow) =>
    row.optionable == null ? null : row.optionable ? 1 : 0,
  dividendGrowth: field("dividendGrowth"),
  dividendGrowth3Y: field("dividendGrowth3Y"),
  return3Y: field("return3Y"),
  return5Y: field("return5Y"),
  flow3M: field("flow3M"),
  flow1Y: field("flow1Y"),
  "1Y": (row: FundRow) => row.performance["1Y"],
};
type Column = {
  key: keyof typeof accessors;
  label: string;
  cell: (row: FundRow) => ReactNode;
  /** Colours the cell by the size of the move. */
  heat?: (typeof longer)[number];
  text?: boolean;
};
const dash = "—";
type Moved =
  | "fromHigh"
  | "fromLow"
  | "average50"
  | "average200"
  | "return3Y"
  | "return5Y"
  | "dividendGrowth"
  | "dividendGrowth3Y"
  | "flow3M"
  | "flow1Y";
const moved = (key: Moved, label: string): Column => ({
  key,
  label,
  cell: (row) => <Change value={accessors[key](row)} />,
});
const size: Column = {
  key: "assets",
  label: "Size",
  cell: (row) => (row.assets == null ? dash : `$${compact(row.assets)}`),
};
const dividendYield: Column = {
  key: "dividendYield",
  label: "Yield",
  cell: (row) =>
    row.dividendYield == null ? dash : `${amount(row.dividendYield)}%`,
};
const price: Column = {
  key: "price",
  label: "Price",
  cell: (row) => (
    <>
      {amount(row.price)} <small className="muted">{row.currency}</small>
    </>
  ),
};
const day: Column = {
  key: "change",
  label: "Day",
  cell: (row) => <Change value={row.change} />,
};
const shares = (value: number | null) =>
  value == null ? dash : compact(value);
const views = {
  overview: [
    {
      key: "category",
      label: "Category",
      text: true,
      cell: (row) =>
        row.categoryEstimated ? (
          <em title="Estimated from the fund’s name">{row.category}</em>
        ) : (
          (row.category ?? fundKinds[fundKind(row.name)])
        ),
    },
    {
      key: "family",
      label: "Issuer",
      text: true,
      cell: (row) => row.family ?? dash,
    },
    {
      key: "turnover",
      label: "Traded a day",
      cell: (row) => `$${compact(row.turnover)}`,
    },
    size,
    {
      key: "expenseRatio",
      label: "Fee",
      cell: (row) =>
        row.expenseRatio == null ? dash : `${amount(row.expenseRatio)}%`,
    },
    dividendYield,
    price,
    day,
    {
      key: "YTD",
      label: "YTD",
      heat: "YTD",
      cell: (row) => percent(row.performance.YTD),
    },
  ],
  performance: [
    price,
    day,
    ...longer.map(
      (window): Column => ({
        key: window,
        label: window,
        heat: window,
        cell: (row) => percent(row.performance[window]),
      }),
    ),
    moved("return3Y", "3Y"),
    moved("return5Y", "5Y"),
  ],
  income: [
    {
      key: "income",
      label: "Income",
      text: true,
      cell: (row) => (row.income ? fundChoices.income[row.income] : dash),
    },
    dividendYield,
    moved("dividendGrowth", "Dividend growth 1Y"),
    moved("dividendGrowth3Y", "A year over 3Y"),
    size,
    moved("flow3M", "Flows 3M"),
    moved("flow1Y", "Flows 1Y"),
    {
      key: "options",
      label: "Options",
      cell: (row) =>
        row.optionable == null ? dash : row.optionable ? "Yes" : "No",
    },
  ],
  technical: [
    price,
    day,
    { key: "volume", label: "Volume", cell: (row) => shares(row.volume) },
    {
      key: "averageVolume",
      label: "Avg volume",
      cell: (row) => shares(row.averageVolume),
    },
    {
      key: "relativeVolume",
      label: "Rel vol",
      cell: (row) => {
        const value = accessors.relativeVolume(row);
        return value == null ? dash : `${amount(value)}x`;
      },
    },
    moved("average50", "vs 50-day"),
    moved("average200", "vs 200-day"),
    moved("fromHigh", "vs 52w high"),
    moved("fromLow", "vs 52w low"),
    { key: "listed", label: "Listed", cell: (row) => row.listed ?? dash },
  ],
} satisfies Record<string, Column[]>;
type View = keyof typeof views;
const viewOptions: readonly (readonly [View, string])[] = [
  ["overview", "Overview"],
  ["performance", "Performance"],
  ["income", "Income & flows"],
  ["technical", "Technical"],
];
const useView = remembered<{
  query: string;
  view: View;
  filters: boolean;
  shown: number;
}>({ query: "", view: "overview", filters: true, shown: PAGE });

const regionNames: Record<FundRegion, string> = {
  us: "US",
  europe: "European",
};

/** Funds listed in the universe's region, each once, ranked by what they trade. */
export function ListedFunds({ select }: { select: (symbol: string) => void }) {
  const { editor } = useScope();
  const { filter, setFilter } = editor;
  const { rows, regions: wanted } = useFunds(filter.region);
  const results = wanted.flatMap(({ data }) => data ?? []);
  const { exclude, etf } = filter;
  const { covered, kept } = useMemo(() => {
    const hidden = new Set(exclude);
    const covered = rows.filter((row) => !hidden.has(row.symbol));
    return { covered, kept: applyFunds(covered, etf) };
  }, [rows, exclude, etf]);
  if (!filter.funds)
    return (
      <Empty title="This universe leaves out ETFs">
        <button
          type="button"
          className="chip"
          onClick={() => setFilter({ ...filter, funds: true })}
        >
          Keep ETFs
        </button>
      </Empty>
    );
  const [first] = results;
  const waiting = wanted.filter(({ data }) => !data);
  if (first)
    return (
      <>
        {waiting.map(({ region, error }) => (
          <p key={region} className="scope-note" role="status">
            {regionNames[region]} ETFs{" "}
            {error && error.status !== 503
              ? "could not be loaded."
              : "are still being gathered."}
          </p>
        ))}
        <FundTable
          covered={covered}
          rows={kept}
          etf={etf}
          onEtf={(next) => setFilter({ ...filter, etf: next })}
          result={first}
          select={select}
        />
      </>
    );
  const failed = wanted.find(({ error }) => error && error.status !== 503);
  if (failed?.error)
    return <Failure error={failed.error} retry={() => void failed.mutate()} />;
  if (wanted.some(({ error }) => error))
    return (
      <Empty title="The fund list is still being built">
        This page checks again every 20 seconds.
      </Empty>
    );
  return <Loading message="Loading ETFs" />;
}

function FundTable({
  covered,
  rows,
  etf,
  onEtf,
  result,
  select,
}: {
  covered: FundRow[];
  /** Those the filters keep. */
  rows: FundRow[];
  etf: FundFilter;
  onEtf: (etf: FundFilter) => void;
  result: FundResult;
  select: (symbol: string) => void;
}) {
  const [view, setView] = useView();
  const query = useDeferredValue(view.query);
  const found = useMemo(() => searchFunds(rows, query), [rows, query]);
  const criteria = fundCriteria(etf).length;
  const flowMonth = useMemo(
    () =>
      covered.reduce((latest, row) => {
        const month = row.flowMonth ?? "";
        return month > latest ? month : latest;
      }, ""),
    [covered],
  );
  const columns: Column[] = views[view.view];
  const { sorted, sort, toggle } = useSort(found, accessors, {
    key: "turnover",
    dir: "desc",
  });
  const change = (patch: Partial<typeof view>) =>
    setView({ ...view, shown: PAGE, ...patch });
  const head = { sort, toggle };
  return (
    <div className="term-stack">
      <div className="mkt-tools">
        <label className="mkt-search">
          <Search aria-hidden />
          <input
            type="search"
            className="studio-select"
            aria-label="Search fund or ticker"
            placeholder="Fund, or tickers with commas"
            autoComplete="off"
            spellCheck={false}
            value={view.query}
            onChange={(event) => change({ query: event.target.value })}
          />
        </label>
        <Segment
          label="Columns"
          value={view.view}
          options={viewOptions}
          onChange={(next) => setView({ ...view, view: next })}
        />
        <Button
          variant="outline"
          size="xs"
          aria-expanded={view.filters}
          onClick={() => setView({ ...view, filters: !view.filters })}
        >
          <SlidersHorizontal /> Filters{criteria ? ` (${criteria})` : ""}
        </Button>
        <span className="mkt-tools-end">
          <span className="mkt-count" aria-live="polite">
            <strong>{found.length.toLocaleString("en-US")}</strong> of{" "}
            {covered.length.toLocaleString("en-US")} funds
          </span>
          <button
            type="button"
            className="chip"
            disabled={!sorted.length}
            onClick={() =>
              downloadCsv(
                sorted.map(({ performance, listings, rate: _, ...row }) => ({
                  ...row,
                  kind: fundKinds[fundKind(row.name)],
                  ...performance,
                  listings: listings.map((item) => item.symbol).join(" "),
                })),
                "etfs",
              )
            }
          >
            Export CSV
          </button>
        </span>
      </div>
      {view.filters ? (
        <FundFilters filter={etf} rows={covered} onChange={onEtf} />
      ) : null}
      {sorted.length ? (
        <div className="desk-table-wrap">
          <table className="data-table term-table fund-table">
            <thead>
              <tr>
                <SortHead label="Ticker" column="symbol" {...head} />
                <SortHead label="Fund" column="name" {...head} />
                {columns.map(({ key, label, text }) => (
                  <SortHead
                    key={key}
                    label={label}
                    column={key}
                    numeric={!text}
                    {...head}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.slice(0, view.shown).map((row) => (
                <tr key={row.symbol}>
                  <th scope="row">
                    <button
                      type="button"
                      className="sym-link"
                      title={row.exchange}
                      onClick={() => select(row.symbol)}
                    >
                      {row.symbol}
                    </button>
                  </th>
                  <td className="fund-name">
                    <span title={row.name}>{row.name}</span>
                    {row.listings.length > 1 ? (
                      <small>
                        {row.listings.slice(1, 6).map((item) => (
                          <button
                            key={item.symbol}
                            type="button"
                            title={`${item.exchange}, ${item.currency}`}
                            onClick={() => select(item.symbol)}
                          >
                            {item.symbol}
                          </button>
                        ))}
                        {row.listings.length > 6
                          ? `+${row.listings.length - 6}`
                          : null}
                      </small>
                    ) : null}
                  </td>
                  {columns.map(({ key, cell, heat, text }) => (
                    <td
                      key={key}
                      className={cn(
                        text ? "fund-text" : "num",
                        heat && "stock-heat",
                        heat &&
                          heatTone(row.performance[heat], heatScale[heat]),
                      )}
                    >
                      {cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No fund matches">
          {criteria ? (
            <button
              type="button"
              className="chip"
              onClick={() => onEtf(anyFund)}
            >
              Clear ETF filters
            </button>
          ) : (
            "Try another name or ticker."
          )}
        </Empty>
      )}
      {sorted.length > view.shown ? (
        <button
          type="button"
          className="chip fund-more"
          onClick={() => setView({ ...view, shown: view.shown + PAGE })}
        >
          Show {Math.min(PAGE, sorted.length - view.shown)} more
        </button>
      ) : null}
      <UniverseSource data={result}>
        funds trading ${compact(result.data.minTurnover)} a day or more, each at
        its busiest listing. Returns are in the listing’s currency, without
        dividends. Categories are Morningstar’s for US funds; those in italics
        are estimated from the name. European sizes and issuers come from
        Deutsche Börse’s monthly Xetra statistics, US options from Cboe, and US
        flows from SEC filings
        {flowMonth ? ` up to ${flowMonth}` : ""}, as a share of the whole fund’s
        net assets. A filter leaves out funds without the figure it needs
      </UniverseSource>
    </div>
  );
}
