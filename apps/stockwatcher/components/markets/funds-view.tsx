"use client";

import { Search } from "lucide-react";
import { useDeferredValue, useMemo } from "react";
import useSWR from "swr";
import { Segment } from "@/components/alt/market";
import {
  api,
  Change,
  Empty,
  Failure,
  Loading,
  SortHead,
  useSort,
} from "@/components/shared";
import { downloadCsv } from "@/lib/export";
import {
  type FundKind,
  type FundResult,
  type FundRow,
  fundKind,
  fundKinds,
  searchFunds,
} from "@/lib/funds";
import { heatScale, heatTone } from "@/lib/heat";
import { performanceWindows } from "@/lib/universe";
import { amount, cn, compact, percent } from "@/lib/utils";
import { UniverseSource } from "./provenance";
import { remembered } from "./use-universe";

const PAGE = 100;
const longer = performanceWindows.filter((window) => window !== "1D");
const accessors = {
  symbol: (row: FundRow) => row.symbol,
  name: (row: FundRow) => row.name,
  price: (row: FundRow) => (row.price == null ? null : row.price * row.rate),
  change: (row: FundRow) => row.change,
  turnover: (row: FundRow) => row.turnover,
  expenseRatio: (row: FundRow) => row.expenseRatio,
  "1W": (row: FundRow) => row.performance["1W"],
  "1M": (row: FundRow) => row.performance["1M"],
  "3M": (row: FundRow) => row.performance["3M"],
  "6M": (row: FundRow) => row.performance["6M"],
  YTD: (row: FundRow) => row.performance.YTD,
  "1Y": (row: FundRow) => row.performance["1Y"],
};
type Kind = "all" | FundKind;
const kinds: readonly (readonly [Kind, string])[] = [
  ["all", "All"],
  ["equity", fundKinds.equity],
  ["bond", fundKinds.bond],
  ["commodity", fundKinds.commodity],
  ["crypto", fundKinds.crypto],
  ["leveraged", fundKinds.leveraged],
];
const useView = remembered<{
  query: string;
  kind: Kind;
  exchange: string;
  shown: number;
}>({ query: "", kind: "all", exchange: "", shown: PAGE });

/** Funds listed in Europe, each once, ranked by what they trade across all their listings. */
export function EuropeanFunds({
  select,
}: {
  select: (symbol: string) => void;
}) {
  const { data, error, mutate } = useSWR<
    FundResult,
    Error & { status?: number }
  >("/api/funds", api, {
    revalidateOnFocus: false,
    dedupingInterval: 60_000,
    refreshInterval: (latest) => (latest ? 10 * 60_000 : 20_000),
  });
  if (data) return <FundTable result={data} select={select} />;
  if (error?.status === 503)
    return (
      <Empty title="The fund list is still being built">
        This page checks again every 20 seconds.
      </Empty>
    );
  if (error) return <Failure error={error} retry={() => void mutate()} />;
  return <Loading message="Loading European funds" />;
}

function FundTable({
  result,
  select,
}: {
  result: FundResult;
  select: (symbol: string) => void;
}) {
  const [view, setView] = useView();
  const query = useDeferredValue(view.query);
  const { rows } = result.data;
  const exchanges = useMemo(
    () =>
      [
        ...new Set(
          rows.flatMap((row) => row.listings.map((item) => item.exchange)),
        ),
      ].sort(),
    [rows],
  );
  const found = useMemo(
    () =>
      searchFunds(rows, query).filter(
        (row) =>
          (view.kind === "all" || fundKind(row.name) === view.kind) &&
          (!view.exchange ||
            row.listings.some((item) => item.exchange === view.exchange)),
      ),
    [rows, query, view.kind, view.exchange],
  );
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
            placeholder="Fund or ticker"
            autoComplete="off"
            spellCheck={false}
            value={view.query}
            onChange={(event) => change({ query: event.target.value })}
          />
        </label>
        <Segment
          label="Kind"
          value={view.kind}
          options={kinds}
          onChange={(kind) => change({ kind })}
        />
        <label className="graph-select">
          <span className="sr-only">Exchange</span>
          <select
            value={view.exchange}
            onChange={(event) => change({ exchange: event.target.value })}
          >
            <option value="">Every exchange</option>
            {exchanges.map((exchange) => (
              <option key={exchange}>{exchange}</option>
            ))}
          </select>
        </label>
        <span className="mkt-tools-end">
          <span className="mkt-count" aria-live="polite">
            <strong>{found.length.toLocaleString("en-US")}</strong> of{" "}
            {rows.length.toLocaleString("en-US")} funds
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
                "european-etfs",
              )
            }
          >
            Export CSV
          </button>
        </span>
      </div>
      {sorted.length ? (
        <div className="desk-table-wrap">
          <table className="data-table term-table fund-table">
            <thead>
              <tr>
                <SortHead label="Ticker" column="symbol" {...head} />
                <SortHead label="Fund" column="name" {...head} />
                <SortHead
                  label="Traded a day"
                  column="turnover"
                  numeric
                  {...head}
                />
                <SortHead label="Fee" column="expenseRatio" numeric {...head} />
                <SortHead label="Price" column="price" numeric {...head} />
                <SortHead label="Day" column="change" numeric {...head} />
                {longer.map((window) => (
                  <SortHead
                    key={window}
                    label={window}
                    column={window}
                    numeric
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
                  <td className="num">${compact(row.turnover)}</td>
                  <td className="num">
                    {row.expenseRatio == null
                      ? "—"
                      : `${amount(row.expenseRatio)}%`}
                  </td>
                  <td className="num">
                    {amount(row.price)}{" "}
                    <small className="muted">{row.currency}</small>
                  </td>
                  <td className="num">
                    <Change value={row.change} />
                  </td>
                  {longer.map((window) => (
                    <td
                      key={window}
                      className={cn(
                        "num stock-heat",
                        heatTone(row.performance[window], heatScale[window]),
                      )}
                    >
                      {percent(row.performance[window])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="No fund matches">
          Try another name, kind or exchange.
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
        its busiest listing. Kinds are read from the fund’s name. Returns are in
        the listing’s currency, without dividends
      </UniverseSource>
    </div>
  );
}
