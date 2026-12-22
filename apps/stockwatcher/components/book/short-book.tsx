"use client";

import useSWR from "swr";
import type { ShortTicker } from "@/lib/alt/market/short-types";
import type { AltResult } from "@/lib/alt/types";
import { mapLimit } from "@/lib/pool";
import {
  borrowPerDay,
  hasShortData,
  type ShortFigures,
  shortFigures,
} from "@/lib/portfolio-shorts";
import { amount, compact, number, tone } from "@/lib/utils";
import { api, Failure, SymbolLink } from "../shared";

export type ShortBookHolding = {
  symbol: string;
  currency: string;
  /** Negative for a short. */
  quantity: number;
  marketValue: number | null;
};

const MAX_SYMBOLS = 40;
const THIRTY_MINUTES = 30 * 60_000;

type Loaded = {
  figures: Map<string, ShortFigures & { source: string; stale: boolean }>;
  failed: string[];
};

async function load(symbols: string[]): Promise<Loaded> {
  const failed: string[] = [];
  let firstError: unknown;
  const figures: Loaded["figures"] = new Map();
  await mapLimit(symbols, 4, async (symbol) => {
    const query = new URLSearchParams({ dataset: "shorts.ticker", symbol });
    try {
      const result = await api<AltResult<ShortTicker>>(`/api/alt?${query}`);
      figures.set(symbol, {
        ...shortFigures(result.data),
        source: result.source,
        stale: result.stale,
      });
    } catch (error) {
      firstError ??= error;
      failed.push(symbol);
    }
  });
  if (!figures.size && firstError) throw firstError;
  return { figures, failed };
}

const fixed = (value: number | null | undefined, suffix = "") =>
  value == null ? "—" : `${value.toFixed(2)}${suffix}`;
const day = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
  });

/** Short interest and borrow terms for every holding, shorts first. */
export function ShortBook({
  holdings,
  select,
}: {
  holdings: ShortBookHolding[];
  select: (symbol: string) => void;
}) {
  const ordered = holdings.toSorted(
    (a, b) =>
      Number(a.quantity > 0) - Number(b.quantity > 0) ||
      a.symbol.localeCompare(b.symbol),
  );
  const covered = ordered.filter((item) => hasShortData(item.symbol));
  const symbols = covered.slice(0, MAX_SYMBOLS).map((item) => item.symbol);
  const { data, error, isLoading, mutate } = useSWR(
    symbols.length ? ["short-book", symbols.join(",")] : null,
    () => load(symbols),
    {
      refreshInterval: THIRTY_MINUTES,
      revalidateOnFocus: false,
      keepPreviousData: true,
      errorRetryCount: 1,
    },
  );
  if (!holdings.length) return null;
  const all = [...(data?.figures.values() ?? [])];
  const settled = all
    .flatMap((item) => (item.settlementDate ? [item.settlementDate] : []))
    .sort()
    .at(-1);
  const borrowAsOf = all
    .flatMap((item) => (item.borrowAsOf ? [item.borrowAsOf] : []))
    .sort()
    .at(-1);
  const sources = [...new Set(all.map((item) => item.source))];
  const left = [
    ...ordered
      .filter((item) => !hasShortData(item.symbol))
      .map((item) => `${item.symbol} (US listings only)`),
    ...(data?.failed ?? []).map((symbol) => `${symbol} (not loaded)`),
    ...covered
      .slice(MAX_SYMBOLS)
      .map((item) => `${item.symbol} (over the symbol limit)`),
  ];
  return (
    <section className="book-section book-shorts">
      <header>
        <h3>Short book</h3>
        {isLoading ? <span className="muted">Loading</span> : null}
      </header>
      <Failure error={error} retry={() => void mutate()} />
      <div className="book-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Symbol</th>
              <th>Side</th>
              <th className="num">Shares</th>
              <th className="num">% float</th>
              <th className="num">Days to cover</th>
              <th className="num">Shares short</th>
              <th className="num">Change</th>
              <th className="num">Borrow fee</th>
              <th className="num">Rebate</th>
              <th className="num">Lendable</th>
              <th className="num">Est. borrow/day</th>
              <th className="num">Fails, 3m</th>
              <th>Reg SHO</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((item) => {
              const row = data?.figures.get(item.symbol);
              const held = item.quantity < 0;
              const cost = held
                ? borrowPerDay(item.marketValue, row?.feeRate ?? null)
                : null;
              return (
                <tr key={`${item.symbol}:${item.currency}`}>
                  <td>
                    <SymbolLink symbol={item.symbol} select={select} />
                  </td>
                  <td>
                    <span className={`side side-${held ? "short" : "buy"}`}>
                      {held ? "Short" : "Long"}
                    </span>
                  </td>
                  <td className="num">{number(item.quantity)}</td>
                  <td className="num">
                    {row?.percentOfFloat == null
                      ? "—"
                      : `${(row.percentOfFloat * 100).toFixed(1)}%`}
                  </td>
                  <td className="num">{fixed(row?.daysToCover)}</td>
                  <td className="num">{compact(row?.sharesShort)}</td>
                  <td className={`num ${tone(row?.changePercent)}`}>
                    {row?.changePercent == null
                      ? "—"
                      : `${row.changePercent > 0 ? "+" : ""}${row.changePercent.toFixed(1)}%`}
                  </td>
                  <td
                    className={`num ${(row?.feeRate ?? 0) >= 10 ? "negative" : ""}`}
                  >
                    {fixed(row?.feeRate, "%")}
                  </td>
                  <td className="num">{fixed(row?.rebateRate, "%")}</td>
                  <td className="num">
                    {row?.available == null
                      ? "—"
                      : `${row.availableMore ? ">" : ""}${compact(row.available)}`}
                  </td>
                  <td className="num">
                    {cost == null ? "—" : `${amount(cost)} ${item.currency}`}
                  </td>
                  <td className="num">
                    {row?.failsValue == null
                      ? "—"
                      : `$${compact(row.failsValue)}`}
                  </td>
                  <td>
                    {row?.threshold == null ? (
                      "—"
                    ) : row.threshold ? (
                      <span className="negative">
                        Listed
                        {row.thresholdDate ? ` ${day(row.thresholdDate)}` : ""}
                      </span>
                    ) : (
                      <span className="muted">No</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <footer className="section-foot">
        <span>
          {sources.join(", ") || "FINRA and IBKR"}
          {settled ? ` · short interest settled ${day(settled)}` : ""}
          {borrowAsOf
            ? ` · borrow terms ${borrowAsOf.replace("T", " ").slice(0, 16)} ET`
            : ""}
          {all.some((item) => item.stale) ? " · stale, refresh failed" : ""}
          {" · "}borrow/day is an estimate: value × fee ÷ 360
        </span>
        {left.length ? <span>No data: {left.join(", ")}</span> : null}
      </footer>
    </section>
  );
}
