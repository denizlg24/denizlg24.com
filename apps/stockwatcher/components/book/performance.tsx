"use client";

import { useState } from "react";
import useSWR from "swr";
import type { Performance as PerformanceData } from "@/lib/portfolio-analytics";
import { compact, tone } from "@/lib/utils";
import { api, Failure, SymbolLink } from "../shared";
import { BookIntraday } from "./intraday";

type Response = PerformanceData & {
  range: string;
  benchmark: string;
  benchmarkSource: string;
  currency: string;
  pnl: number;
  netFlows: number;
  contributors: {
    symbol: string;
    currency: string;
    pnl: number;
    contributionPercent: number | null;
  }[];
  missing: string[];
  asOf: string | null;
  legs: Record<
    "long" | "short",
    { pnl: number; timeWeightedReturnPercent: number | null } | null
  >;
};

const ranges = ["1D", "1M", "3M", "YTD", "1Y", "3Y"] as const;
const benchmarks = [
  { symbol: "SPY", label: "S&P 500" },
  { symbol: "QQQ", label: "Nasdaq 100" },
  { symbol: "ACWI", label: "MSCI ACWI" },
  { symbol: "IWM", label: "Russell 2000" },
  { symbol: "EFA", label: "MSCI EAFE" },
] as const;

const W = 720;
const H = 200;
const PAD = { top: 10, right: 46, bottom: 22, left: 4 };

const pct = (value: number | null | undefined, digits = 1, sign = true) =>
  value == null
    ? "—"
    : `${sign && value > 0 ? "+" : ""}${value.toFixed(digits)}%`;

function Chart({ data }: { data: Response }) {
  const [hover, setHover] = useState<number | null>(null);
  const points = data.series;
  if (points.length < 2)
    return <p className="book-none">Not enough history in this window.</p>;
  const values = points.flatMap((point) =>
    point.bench == null ? [point.book] : [point.book, point.bench],
  );
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const x = (i: number) =>
    PAD.left + (i / (points.length - 1)) * (W - PAD.left - PAD.right);
  const y = (value: number) =>
    PAD.top + ((high - value) / span) * (H - PAD.top - PAD.bottom);
  const path = (read: (i: number) => number | null) => {
    let d = "";
    let pen = false;
    points.forEach((_, i) => {
      const value = read(i);
      if (value == null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(value).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const book = path((i) => points[i].book);
  const bench = path((i) => points[i].bench);
  const area = `${book}L${x(points.length - 1)},${y(low)}L${x(0)},${y(low)}Z`;
  const ticks = [low, (low + high) / 2, high].map(
    (value) => Math.round(value * 10) / 10,
  );
  const labels = [0, Math.floor((points.length - 1) / 2), points.length - 1];
  // The previous window stays on screen while a new one loads, so a hover
  // index from a longer series can outrun this one.
  const shown =
    hover == null ? points.length - 1 : Math.min(hover, points.length - 1);
  const at = points[shown];
  const ahead = at.bench != null && at.book >= at.bench;
  return (
    <div className="book-chart">
      <div className="book-chart-readout" aria-live="polite">
        <span>
          {new Date(`${at.date}T00:00:00Z`).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
            timeZone: "UTC",
          })}
        </span>
        <span>
          <i className="book-key book-key-book" /> Book{" "}
          <strong className={tone(at.book)}>{pct(at.book, 2)}</strong>
        </span>
        <span>
          <i className="book-key book-key-bench" /> {data.benchmark}{" "}
          <strong className={tone(at.bench)}>{pct(at.bench, 2)}</strong>
        </span>
        {at.bench != null ? (
          <span className={ahead ? "positive" : "negative"}>
            {pct(at.book - at.bench, 2)} {ahead ? "ahead" : "behind"}
          </span>
        ) : null}
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="book-chart-svg"
        role="img"
        aria-label={`Book ${pct(data.bookReturn)} versus ${data.benchmark} ${pct(data.benchReturn)} over ${data.range}`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const ratio = ((event.clientX - box.left) / box.width) * W - PAD.left;
          const index = Math.round(
            (ratio / (W - PAD.left - PAD.right)) * (points.length - 1),
          );
          setHover(Math.max(0, Math.min(points.length - 1, index)));
        }}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(tick)}
              y2={y(tick)}
              className={tick === 0 ? "book-zero" : "book-grid"}
            />
            <text x={W - PAD.right + 6} y={y(tick) + 3} className="book-axis">
              {pct(tick, 1)}
            </text>
          </g>
        ))}
        {labels.map((i) => (
          <text
            key={i}
            x={x(i)}
            y={H - 6}
            textAnchor={
              i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"
            }
            className="book-axis"
          >
            {new Date(`${points[i].date}T00:00:00Z`).toLocaleDateString(
              "en-US",
              { month: "short", year: "2-digit", timeZone: "UTC" },
            )}
          </text>
        ))}
        <path d={area} className="book-area" />
        <path d={bench} className="book-line-bench" />
        <path d={book} className="book-line-book" />
        <line
          x1={x(shown)}
          x2={x(shown)}
          y1={PAD.top}
          y2={H - PAD.bottom}
          className="book-cursor"
        />
        <circle cx={x(shown)} cy={y(at.book)} r={3.5} className="book-dot" />
        {at.bench != null ? (
          <circle
            cx={x(shown)}
            cy={y(at.bench)}
            r={3}
            className="book-dot-bench"
          />
        ) : null}
      </svg>
    </div>
  );
}

export function BookPerformance({
  bookId,
  select,
}: {
  bookId?: string;
  select: (symbol: string) => void;
}) {
  const [range, setRange] = useState<(typeof ranges)[number]>("1Y");
  const [benchmark, setBenchmark] = useState<string>("SPY");
  const intraday = range === "1D";
  const query = new URLSearchParams({ range, benchmark });
  if (bookId) query.set("bookId", bookId);
  const { data, error, isLoading } = useSWR<Response>(
    intraday ? null : `/api/performance?${query}`,
    api,
    { revalidateOnFocus: false, keepPreviousData: true },
  );
  const ranked = [...(data?.contributors ?? [])].sort((a, b) => b.pnl - a.pnl);
  const leaders = ranked.filter((item) => item.pnl > 0).slice(0, 4);
  const laggards = ranked
    .filter((item) => item.pnl < 0)
    .slice(-4)
    .reverse();
  return (
    <section className="book-section book-performance">
      <header>
        <h3>Performance</h3>
        <div className="row-actions">
          <select
            className="book-bench-select"
            aria-label="Benchmark"
            value={benchmark}
            onChange={(event) => setBenchmark(event.target.value)}
          >
            {benchmarks.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                vs {item.symbol} · {item.label}
              </option>
            ))}
          </select>
          <div className="seg" role="group" aria-label="Window">
            {ranges.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={range === item}
                onClick={() => setRange(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      </header>
      {intraday ? <BookIntraday bookId={bookId} benchmark={benchmark} /> : null}
      {intraday ? null : <Failure error={error} />}
      {intraday ? null : !data && isLoading ? (
        <p className="book-none">Rebuilding the book day by day…</p>
      ) : data ? (
        <div
          className="book-performance-body"
          data-loading={isLoading || undefined}
        >
          <dl className="book-perf-stats">
            <div>
              <dt>Time-weighted</dt>
              <dd className={tone(data.bookReturn)}>{pct(data.bookReturn)}</dd>
            </div>
            <div>
              <dt>{data.benchmark}</dt>
              <dd className={tone(data.benchReturn)}>
                {pct(data.benchReturn)}
              </dd>
            </div>
            <div>
              <dt>Excess</dt>
              <dd className={tone(data.excess)}>{pct(data.excess)}</dd>
            </div>
            <div>
              <dt>P&amp;L · {data.currency}</dt>
              <dd className={tone(data.pnl)}>
                {data.pnl > 0 ? "+" : ""}
                {compact(data.pnl)}
              </dd>
            </div>
            <div>
              <dt>Volatility</dt>
              <dd>{pct(data.volatility, 1, false)}</dd>
            </div>
            <div>
              <dt>Max drawdown</dt>
              <dd className="negative">{pct(data.maxDrawdown)}</dd>
            </div>
            <div>
              <dt>Beta</dt>
              <dd>{data.beta == null ? "—" : data.beta.toFixed(2)}</dd>
            </div>
            <div>
              <dt>Tracking error</dt>
              <dd>{pct(data.trackingError, 1, false)}</dd>
            </div>
            <div>
              <dt>Days ahead</dt>
              <dd>{pct(data.hitRate, 0, false)}</dd>
            </div>
          </dl>
          {data.legs.short ? (
            <dl className="book-perf-stats">
              {(
                [
                  ["Long leg", data.legs.long],
                  ["Short leg", data.legs.short],
                ] as const
              ).map(([label, leg]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd className={tone(leg?.timeWeightedReturnPercent)}>
                    {pct(leg?.timeWeightedReturnPercent)}
                    {leg ? (
                      <small>
                        {" "}
                        {leg.pnl > 0 ? "+" : ""}
                        {compact(leg.pnl)} {data.currency}
                      </small>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          <Chart data={data} />
          <div className="book-drivers">
            {[
              { label: "Drove it", list: leaders },
              { label: "Held it back", list: laggards },
            ].map(({ label, list }) => (
              <div key={label}>
                <h4>{label}</h4>
                <ol>
                  {list.length ? (
                    list.map((item) => (
                      <li key={`${item.symbol}-${item.currency}`}>
                        <SymbolLink symbol={item.symbol} select={select} />
                        <span className={`num ${tone(item.pnl)}`}>
                          {item.pnl > 0 ? "+" : ""}
                          {compact(item.pnl)}
                        </span>
                        <span className="num muted">
                          {pct(item.contributionPercent, 2)}
                        </span>
                      </li>
                    ))
                  ) : (
                    <li className="muted">—</li>
                  )}
                </ol>
              </div>
            ))}
          </div>
          <footer className="section-foot">
            <span>
              Rebuilt from your trades at Yahoo Finance daily closes, in{" "}
              {data.currency} · {data.days} trading days · dividends not tracked
              {data.legs.short
                ? " · returns on gross exposure, borrow fees not included"
                : ""}
            </span>
            <span>
              {data.missing.length
                ? `No history: ${data.missing.join(", ")}`
                : `${data.benchmark} price return · ${data.benchmarkSource}`}
              {data.asOf
                ? ` · as of ${new Date(data.asOf).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`
                : ""}
            </span>
          </footer>
        </div>
      ) : null}
    </section>
  );
}
