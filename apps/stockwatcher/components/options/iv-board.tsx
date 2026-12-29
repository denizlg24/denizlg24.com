"use client";

import { useState } from "react";
import { Gate, Provenance, useAlt } from "@/components/alt/market";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import { Empty, SortHead, useSort } from "@/components/shared";
import type { IvBoard, IvBoardRow } from "@/lib/alt/market/finviz-types";
import { downloadCsv } from "@/lib/export";
import { amount, tone } from "@/lib/utils";
import { Choice } from "./chain";
import { fixed, money, vol } from "./parts";

const accessors = {
  symbol: (row: IvBoardRow) => row.symbol,
  spot: (row: IvBoardRow) => row.spot,
  iv30: (row: IvBoardRow) => row.iv30,
  change1d: (row: IvBoardRow) => row.change1d,
  change5d: (row: IvBoardRow) => row.change5d,
  change21d: (row: IvBoardRow) => row.change21d,
  percentile: (row: IvBoardRow) => row.percentile,
  rv30: (row: IvBoardRow) => row.rv30,
  premiumOverRealised: (row: IvBoardRow) => row.premiumOverRealised,
  slope: (row: IvBoardRow) => row.slope,
  skew30: (row: IvBoardRow) => row.skew30,
  putCallVolume: (row: IvBoardRow) => row.putCallVolume,
  gamma: (row: IvBoardRow) => row.gamma,
};
type Key = keyof typeof accessors;
const heads: [Key, string, string][] = [
  ["spot", "Price", "Close of the session"],
  ["iv30", "30-day IV", "At-the-money volatility at a 30-day horizon"],
  ["change1d", "1D", "Change in volatility points over one session"],
  ["change5d", "1W", "Change over five sessions"],
  ["change21d", "1M", "Change over 21 sessions"],
  ["percentile", "Percentile", "Share of earlier readings that were lower"],
  ["rv30", "Realised", "Volatility of the last 30 daily returns"],
  [
    "premiumOverRealised",
    "IV less realised",
    "What options charge above recent movement",
  ],
  ["slope", "90d less 30d", "Negative when the near term is bid up"],
  [
    "skew30",
    "Skew",
    "25-delta call IV less put IV; negative when puts cost more",
  ],
  ["putCallVolume", "P/C volume", "Put contracts traded per call"],
  ["gamma", "Net gamma", "Estimated dealer gamma per 1% move"],
];
const views = [
  ["all", "Everything", "iv30"],
  ["rising", "Volatility rising", "change5d"],
  ["rich", "Rich against realised", "premiumOverRealised"],
  ["cheap", "Cheap for its history", "percentile"],
  ["stressed", "Near term bid up", "slope"],
] as const;
type View = (typeof views)[number][0];
const matches: Record<View, (row: IvBoardRow) => boolean> = {
  all: () => true,
  rising: (row) => (row.change5d ?? 0) > 0,
  rich: (row) => (row.premiumOverRealised ?? 0) > 0,
  cheap: (row) => row.percentile != null && row.percentile <= 20,
  stressed: (row) => (row.slope ?? 0) < 0,
};

const signed = (value: number | null) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}`;

function BoardTable({
  rows,
  view,
  select,
}: {
  rows: IvBoardRow[];
  view: View;
  select: (symbol: string) => void;
}) {
  const { sorted, sort, toggle } = useSort<IvBoardRow, Key>(rows, accessors, {
    key: views.find(([key]) => key === view)?.[2] ?? "iv30",
    dir: view === "cheap" || view === "stressed" ? "asc" : "desc",
  });
  return (
    <div className="term-table-wrap opt-list">
      <table className="data-table term-table">
        <thead>
          <tr>
            <SortHead
              label="Ticker"
              column="symbol"
              sort={sort}
              toggle={toggle}
            />
            {heads.map(([key, label]) => (
              <SortHead
                key={key}
                label={label}
                column={key}
                sort={sort}
                toggle={toggle}
                numeric
              />
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => (
            <tr key={row.symbol}>
              <td>
                <button
                  type="button"
                  className="security-link"
                  onClick={() => select(row.symbol)}
                >
                  {row.symbol}
                </button>
              </td>
              <td className="num">{amount(row.spot)}</td>
              <td className="num">{vol(row.iv30)}</td>
              <td className="num">{signed(row.change1d)}</td>
              <td className="num">{signed(row.change5d)}</td>
              <td className="num">{signed(row.change21d)}</td>
              <td className="num" title={`${row.observations} readings`}>
                {row.percentile == null ? "—" : `${row.percentile.toFixed(0)}%`}
              </td>
              <td className="num">{vol(row.rv30)}</td>
              <td className="num">{signed(row.premiumOverRealised)}</td>
              <td className="num">{signed(row.slope)}</td>
              <td className="num">{signed(row.skew30)}</td>
              <td className="num">{fixed(row.putCallVolume)}</td>
              <td className={`num ${tone(row.gamma)}`}>{money(row.gamma)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Implied volatility across the market: what moved, what is rich, what is cheap. */
export function VolatilityBoard({
  search,
  select,
}: {
  search: string;
  select: (symbol: string) => void;
}) {
  const scope = useScope();
  const [view, setView] = useState<View>("all");
  const state = useAlt<IvBoard>("options.board");
  return (
    <>
      <div className="opt-filters">
        <Choice
          label="Show"
          value={view}
          options={views.map(([key, label]) => [key, label] as const)}
          onChange={setView}
        />
      </div>
      <Gate state={state}>
        {(result) => {
          const scoped = scope.pick(result.data.rows, (row) => row.symbol);
          const rows = scoped.filter(
            (row) => row.symbol.startsWith(search) && matches[view](row),
          );
          const samples = result.data.rows.map((row) => row.observations);
          return (
            <>
              {rows.length ? (
                <BoardTable
                  key={view}
                  rows={rows}
                  view={view}
                  select={select}
                />
              ) : (
                <Empty title="Nothing matches these filters" />
              )}
              <ScopeNote
                shown={scoped.length}
                total={result.data.rows.length}
                noun="tickers"
              />
              <div className="term-toolbar">
                <Provenance
                  result={result}
                  detail={`${result.data.rows.length} tickers with liquid options`}
                />
                <button
                  type="button"
                  className="chip"
                  disabled={!rows.length}
                  onClick={() => downloadCsv(rows, "volatility-board")}
                >
                  Export CSV
                </button>
              </div>
              <p className="term-source">
                Changes, skew and differences are in volatility points.
                Percentiles use {Math.min(...samples)} to {Math.max(...samples)}{" "}
                daily readings a ticker; hover one for its count.
              </p>
            </>
          );
        }}
      </Gate>
    </>
  );
}
