"use client";

import { X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import useSWR from "swr";
import { Segment } from "@/components/alt/market";
import { api, Empty, Failure, Loading } from "@/components/shared";
import { Button } from "@/components/ui/button";
import {
  type BetaConfig,
  type BetaDisplay,
  type BetaInterval,
  betaDisplays,
  betaIntervalDays,
  betaIntervalLabels,
  betaIntervals,
  betaWindowPresets,
  defaultBetaConfig,
  MIN_BETA_OBSERVATIONS,
  sameBetaConfig,
  THIN_BETA_OBSERVATIONS,
} from "@/lib/beta-config";
import {
  asynchronous,
  type BenchmarkStudy,
  type BetaEstimate,
  benchmarkStudy,
  residualCurve,
  rollingEstimates,
  yearsFor,
} from "@/lib/beta-study";
import { downloadCsv } from "@/lib/export";
import type { HoldingProfile } from "@/lib/portfolio-analytics";
import { sectorFunds } from "@/lib/universe";
import { percent, tone } from "@/lib/utils";
import { axisTick, ChartTip, dateTick, fullDate, useHistory } from "./quant";
import { SymbolSearch } from "./symbol-search";

const names: Record<string, string> = {
  "^GSPC": "S&P 500",
  "^NDX": "Nasdaq 100",
  "^RUT": "Russell 2000",
  "^DJI": "Dow Jones",
  "^STOXX50E": "Euro Stoxx 50",
  "^FTSE": "FTSE 100",
  "^GDAXI": "DAX",
  "^N225": "Nikkei 225",
  ACWI: "World (ACWI)",
};
const homeIndex: Record<string, string> = {
  L: "^FTSE",
  DE: "^GDAXI",
  T: "^N225",
  AS: "^STOXX50E",
  PA: "^STOXX50E",
  MI: "^STOXX50E",
  MC: "^STOXX50E",
  BR: "^STOXX50E",
  LS: "^STOXX50E",
};
const displayLabels: Record<BetaDisplay, string> = {
  rolling: "Rolling beta",
  scatter: "Scatter",
  table: "Tables",
  residual: "Return beyond beta",
};
const strokes = [
  "var(--chart-3)",
  "var(--chart-2)",
  "var(--chart-4)",
  "var(--chart-1)",
];
const dashes = [undefined, "7 3", "2 3", "10 3 2 3"];
const historyYears = [1, 2, 3, 5, 10, 15, 20];
const MAX_BENCHMARKS = 4;
const MAX_WINDOWS = 4;

const fixed = (value: number | null | undefined, digits = 2) =>
  value == null ? "—" : value.toFixed(digits);
const range = (estimate: BetaEstimate) =>
  `${fixed(estimate.low)} to ${fixed(estimate.high)}`;

/** "60 weeks", "24 × 15 days": a rolling window in words. */
const windowLabel = (window: number, interval: BetaInterval) =>
  interval === "1d"
    ? `${window} days`
    : interval === "1wk"
      ? `${window} weeks`
      : `${window} × ${betaIntervalLabels[interval]}`;
const span = (window: number, interval: BetaInterval) => {
  const exact = (window * betaIntervalDays[interval]) / 252;
  const years = Number(exact.toFixed(1));
  const months = Math.max(1, Math.round(exact * 12));
  if (years >= 1) return `about ${years} ${years === 1 ? "year" : "years"}`;
  return `about ${months} ${months === 1 ? "month" : "months"}`;
};
/** The interval as an adjective: "weekly", "15-day". */
const spanWord = (interval: BetaInterval) =>
  betaIntervalLabels[interval].toLowerCase().replace(" days", "-day");

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="beta-field" role="group" aria-label={label}>
      <span className="beta-label" aria-hidden>
        {label}
      </span>
      <div className="beta-controls">{children}</div>
    </div>
  );
}

function Swatch({ index }: { index: number }) {
  return (
    <svg className="beta-swatch" viewBox="0 0 18 6" aria-hidden>
      <line
        x1="0"
        x2="18"
        y1="3"
        y2="3"
        stroke={strokes[index]}
        strokeWidth="2.5"
        strokeDasharray={dashes[index]}
      />
    </svg>
  );
}

function Removable({
  children,
  label,
  onRemove,
}: {
  children: ReactNode;
  label: string;
  onRemove?: () => void;
}) {
  return (
    <span className="chip beta-chip">
      {children}
      {onRemove ? (
        <button type="button" aria-label={`Remove ${label}`} onClick={onRemove}>
          <X aria-hidden />
        </button>
      ) : null}
    </span>
  );
}

function WindowInput({ onAdd }: { onAdd: (window: number) => void }) {
  const [text, setText] = useState("");
  const value = Number(text);
  const valid = Number.isInteger(value) && value >= 12 && value <= 500;
  return (
    <form
      className="beta-window"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onAdd(value);
        setText("");
      }}
    >
      <input
        className="studio-select"
        inputMode="numeric"
        placeholder="12–500"
        aria-label="Add a rolling window, 12 to 500 returns"
        aria-invalid={text !== "" && !valid}
        value={text}
        maxLength={3}
        onChange={(event) =>
          setText(event.target.value.replace(/\D/g, "").slice(0, 3))
        }
      />
      <button type="submit" className="chip" disabled={!valid}>
        Add
      </button>
    </form>
  );
}

function ConfigBar({
  ticker,
  config,
  change,
  missing,
  suggestions,
  actions,
}: {
  ticker: string;
  config: BetaConfig;
  change: (patch: Partial<BetaConfig>) => void;
  missing: string[];
  suggestions: { symbol: string; label: string }[];
  actions: ReactNode;
}) {
  const { benchmarks, interval, windows, displays } = config;
  const addBenchmark = (symbol: string) => {
    if (benchmarks.includes(symbol) || benchmarks.length >= MAX_BENCHMARKS)
      return;
    change({ benchmarks: [...benchmarks, symbol] });
  };
  const addWindow = (window: number) => {
    if (windows.includes(window) || windows.length >= MAX_WINDOWS) return;
    change({ windows: [...windows, window].sort((a, b) => a - b) });
  };
  const years = historyYears.includes(config.years)
    ? historyYears
    : [...historyYears, config.years].sort((a, b) => a - b);
  const presets = betaWindowPresets[interval]
    .filter((window) => !windows.includes(window))
    .sort((a, b) => a - b);
  return (
    <div className="beta-config">
      <Field label="Against">
        {benchmarks.map((symbol, index) => (
          <Removable
            key={symbol}
            label={symbol}
            onRemove={
              benchmarks.length > 1
                ? () =>
                    change({
                      benchmarks: benchmarks.filter((item) => item !== symbol),
                    })
                : undefined
            }
          >
            <Swatch index={index} />
            {symbol}
            {names[symbol] ? <small>{names[symbol]}</small> : null}
            {missing.includes(symbol) ? (
              <small className="negative">no history</small>
            ) : null}
          </Removable>
        ))}
        {benchmarks.length < MAX_BENCHMARKS ? (
          <>
            <SymbolSearch
              label="Add a benchmark"
              placeholder="Index, fund or stock"
              exclude={[ticker, ...benchmarks]}
              onPick={addBenchmark}
            />
            {suggestions.map((item) => (
              <button
                key={item.symbol}
                type="button"
                className="beta-suggest"
                title={`Add ${item.symbol}`}
                onClick={() => addBenchmark(item.symbol)}
              >
                {item.label}
              </button>
            ))}
          </>
        ) : (
          <span className="term-source">Four at most</span>
        )}
      </Field>
      <Field label="Returns over">
        <Segment
          label="Return interval"
          value={interval}
          options={betaIntervals.map(
            (key) => [key, betaIntervalLabels[key]] as const,
          )}
          onChange={(next) =>
            change({
              interval: next,
              // Windows count returns, so the default one is re-picked for the new interval.
              windows:
                windows.length === 1 &&
                windows[0] === betaWindowPresets[interval][0]
                  ? [betaWindowPresets[next][0]]
                  : windows,
            })
          }
        />
      </Field>
      <Field label="History">
        <Segment
          label="History length"
          value={String(config.years)}
          options={years.map((year) => [String(year), `${year}Y`] as const)}
          onChange={(year) => change({ years: Number(year) })}
        />
      </Field>
      <Field label="Rolling window">
        {windows.map((window) => (
          <Removable
            key={window}
            label={windowLabel(window, interval)}
            onRemove={
              windows.length > 1
                ? () =>
                    change({
                      windows: windows.filter((item) => item !== window),
                    })
                : undefined
            }
          >
            {windowLabel(window, interval)}
            <small>{span(window, interval)}</small>
          </Removable>
        ))}
        {windows.length < MAX_WINDOWS ? (
          <>
            {presets.map((window) => (
              <button
                key={window}
                type="button"
                className="beta-suggest"
                title={`Add ${windowLabel(window, interval)}, ${span(window, interval)}`}
                onClick={() => addWindow(window)}
              >
                {window}
              </button>
            ))}
            <WindowInput onAdd={addWindow} />
          </>
        ) : null}
      </Field>
      <Field label="Show">
        {betaDisplays.map((display) => {
          const on = displays.includes(display);
          return (
            <button
              key={display}
              type="button"
              className="chip"
              aria-pressed={on}
              disabled={on && displays.length === 1}
              onClick={() =>
                change({
                  displays: on
                    ? displays.filter((item) => item !== display)
                    : [...displays, display],
                })
              }
            >
              {displayLabels[display]}
            </button>
          );
        })}
      </Field>
      <Field label="Beta">
        <Segment
          label="Raw or adjusted beta"
          value={config.adjusted ? "adjusted" : "raw"}
          options={[
            ["raw", "Raw"],
            ["adjusted", "Blume-adjusted"],
          ]}
          onChange={(value) => change({ adjusted: value === "adjusted" })}
        />
        <button
          type="button"
          className="chip"
          aria-pressed={config.band}
          onClick={() => change({ band: !config.band })}
        >
          95% band
        </button>
      </Field>
      <div className="beta-actions">{actions}</div>
    </div>
  );
}

/** Names the lines when a chart holds more than one. */
function Legend({
  studies,
  slots,
}: {
  studies: BenchmarkStudy[];
  slots: number[];
}) {
  if (studies.length < 2) return null;
  return (
    <ul className="quant-legend">
      {studies.map((study, i) => (
        <li key={study.symbol}>
          <Swatch index={slots[i]} /> {study.symbol}
        </li>
      ))}
    </ul>
  );
}

function RollingChart({
  studies,
  slots,
  window,
  config,
}: {
  studies: BenchmarkStudy[];
  slots: number[];
  window: number;
  config: BetaConfig;
}) {
  const { interval, adjusted, band, years } = config;
  const rows = useMemo(() => {
    const byTime = new Map<number, Record<string, number | [number, number]>>();
    studies.forEach((study, i) => {
      for (const point of rollingEstimates(study.returns, window, adjusted)) {
        const row = byTime.get(point.time) ?? { time: point.time };
        row[`beta${i}`] = point.beta;
        row[`band${i}`] = [point.low, point.high];
        byTime.set(point.time, row);
      }
    });
    return [...byTime].sort(([a], [b]) => a - b).map(([, row]) => row);
  }, [studies, window, adjusted]);
  const title = windowLabel(window, interval);
  if (rows.length < 2) {
    const have = Math.max(0, ...studies.map((study) => study.returns.length));
    return (
      <section className="term-block">
        <h3>Rolling beta, {title}</h3>
        <Empty title="Not enough history for this window">
          {have} returns in {years} {years === 1 ? "year" : "years"}; the window
          needs {window}. Use a shorter window or at least{" "}
          {yearsFor(interval, window + 1)} years.
        </Empty>
      </section>
    );
  }
  return (
    <section className="term-block">
      <h3>Rolling beta, {title}</h3>
      <Legend studies={studies} slots={slots} />
      <div className="quant-chart beta-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="time"
              type="number"
              domain={["dataMin", "dataMax"]}
              tickFormatter={dateTick(years)}
              tick={axisTick}
              minTickGap={50}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={44}
              tick={axisTick}
              tickFormatter={(value: number) => value.toFixed(2)}
              domain={["auto", "auto"]}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine
              y={1}
              stroke="var(--strong-border)"
              strokeDasharray="3 3"
            />
            <Tooltip
              content={<ChartTip format={(value) => fixed(value)} />}
              isAnimationActive={false}
            />
            {band
              ? studies.map((study, i) => (
                  <Area
                    key={study.symbol}
                    dataKey={`band${i}`}
                    stroke="none"
                    fill={strokes[slots[i]]}
                    fillOpacity={studies.length > 2 ? 0.08 : 0.14}
                    connectNulls
                    activeDot={false}
                    isAnimationActive={false}
                  />
                ))
              : null}
            {studies.map((study, i) => (
              <Line
                key={study.symbol}
                dataKey={`beta${i}`}
                name={study.symbol}
                stroke={strokes[slots[i]]}
                strokeDasharray={dashes[slots[i]]}
                strokeWidth={1.8}
                dot={rows.length < 40 ? { r: 2 } : false}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function ScatterPlot({
  study,
  slot,
  ticker,
}: {
  study: BenchmarkStudy;
  slot: number;
  ticker: string;
}) {
  const { full, returns, symbol } = study;
  const points = returns.map((item) => ({
    time: item.time,
    x: item.x * 100,
    y: item.y * 100,
  }));
  const xs = points.map((point) => point.x);
  const mean = (values: number[]) =>
    values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  const centre = { x: mean(xs), y: mean(points.map((point) => point.y)) };
  const line = full
    ? [Math.min(...xs), Math.max(...xs)].map((x) => ({
        x,
        y: centre.y + full.beta * (x - centre.x),
      }))
    : [];
  return (
    <section className="term-block">
      <h3>
        {ticker} against {symbol}
      </h3>
      {points.length ? (
        <div className="quant-chart beta-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 8, left: 0, bottom: 10 }}>
              <CartesianGrid stroke="var(--rule)" />
              <XAxis
                type="number"
                dataKey="x"
                name={symbol}
                tick={axisTick}
                tickFormatter={(value: number) => `${value.toFixed(0)}%`}
                domain={["auto", "auto"]}
                label={{
                  value: `${symbol} return`,
                  position: "insideBottom",
                  offset: -6,
                  fill: "var(--muted-foreground)",
                  fontSize: 11,
                }}
              />
              <YAxis
                type="number"
                dataKey="y"
                name={ticker}
                tick={axisTick}
                tickFormatter={(value: number) => `${value.toFixed(0)}%`}
                width={44}
                domain={["auto", "auto"]}
              />
              <ZAxis range={points.length > 200 ? [12, 12] : [30, 30]} />
              <ReferenceLine x={0} stroke="var(--strong-border)" />
              <ReferenceLine y={0} stroke="var(--strong-border)" />
              <Tooltip
                isAnimationActive={false}
                content={({ active, payload }) => {
                  const time: unknown = payload?.[0]?.payload?.time;
                  const point = points.find((item) => item.time === time);
                  if (!active || !point) return null;
                  return (
                    <div className="quant-tip">
                      <b>{fullDate(point.time)}</b>
                      <span>
                        {symbol} {percent(point.x)}
                      </span>
                      <span>
                        {ticker} {percent(point.y)}
                      </span>
                    </div>
                  );
                }}
              />
              <Scatter
                data={points}
                fill={strokes[slot]}
                fillOpacity={0.45}
                isAnimationActive={false}
              />
              <Scatter
                data={line}
                line={{ stroke: "var(--foreground)", strokeWidth: 1.8 }}
                shape={() => <g />}
                isAnimationActive={false}
              />
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <Empty title="No shared trading days" />
      )}
      <p className="term-source">
        {full
          ? `Fitted line: beta ${fixed(full.beta)}, R² ${fixed(full.r2)}, ${full.observations} returns`
          : `${returns.length} returns, too few to fit a line`}
      </p>
    </section>
  );
}

function ResidualChart({
  studies,
  slots,
  years,
}: {
  studies: BenchmarkStudy[];
  slots: number[];
  years: number;
}) {
  const rows = useMemo(() => {
    const byTime = new Map<number, Record<string, number>>();
    studies.forEach((study, i) => {
      if (!study.full) return;
      for (const point of residualCurve(study.returns, study.full.beta)) {
        const row = byTime.get(point.time) ?? { time: point.time };
        row[`left${i}`] = point.cumulative;
        byTime.set(point.time, row);
      }
    });
    return [...byTime].sort(([a], [b]) => a - b).map(([, row]) => row);
  }, [studies]);
  return (
    <section className="term-block">
      <h3>Return beyond beta</h3>
      <Legend studies={studies} slots={slots} />
      {rows.length ? (
        <div className="quant-chart beta-chart">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart
              data={rows}
              margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
            >
              <CartesianGrid vertical={false} stroke="var(--rule)" />
              <XAxis
                dataKey="time"
                type="number"
                domain={["dataMin", "dataMax"]}
                tickFormatter={dateTick(years)}
                tick={axisTick}
                minTickGap={50}
                axisLine={false}
                tickLine={false}
              />
              <YAxis
                orientation="right"
                width={52}
                tick={axisTick}
                tickFormatter={(value: number) => `${value.toFixed(0)}%`}
                axisLine={false}
                tickLine={false}
              />
              <ReferenceLine y={0} stroke="var(--strong-border)" />
              <Tooltip
                content={<ChartTip format={(value) => percent(value)} />}
                isAnimationActive={false}
              />
              {studies.map((study, i) => (
                <Line
                  key={study.symbol}
                  dataKey={`left${i}`}
                  name={study.symbol}
                  stroke={strokes[slots[i]]}
                  strokeDasharray={dashes[slots[i]]}
                  strokeWidth={1.6}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <Empty title="No beta to subtract yet" />
      )}
      <p className="term-source">
        Each return less beta × the benchmark&apos;s return, summed. Uses the
        full-history beta, so it describes the past rather than a strategy.
      </p>
    </section>
  );
}

function EstimateCells({
  estimate,
  adjusted,
}: {
  estimate: BetaEstimate;
  adjusted: boolean;
}) {
  return (
    <>
      <td className="num" data-lead={!adjusted || undefined}>
        {fixed(estimate.beta)}
      </td>
      <td className="num" data-lead={adjusted || undefined}>
        {fixed(estimate.adjustedBeta)}
      </td>
      <td className="num">{range(estimate)}</td>
      <td className="num">{fixed(estimate.r2)}</td>
      <td className="num">{fixed(estimate.correlation)}</td>
      <td className={`num ${tone(estimate.alpha)}`}>
        {percent(estimate.alpha)}
      </td>
      <td className="num">{fixed(estimate.standardError, 3)}</td>
      <td className="num">
        {estimate.observations}
        {estimate.observations < THIN_BETA_OBSERVATIONS ? (
          <span className="beta-thin"> few</span>
        ) : null}
      </td>
    </>
  );
}

function EstimateTable({
  studies,
  slots,
  config,
}: {
  studies: BenchmarkStudy[];
  slots: number[];
  config: BetaConfig;
}) {
  return (
    <section className="term-block">
      <h3>Estimates</h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table beta-table">
          <thead>
            <tr>
              <th>Benchmark</th>
              <th>Sample</th>
              <th className="num">Beta</th>
              <th className="num" title="0.67 × raw beta + 0.33">
                Adjusted
              </th>
              <th className="num">95% range</th>
              <th className="num">R²</th>
              <th className="num">Correlation</th>
              <th className="num" title="Regression intercept × periods a year">
                Alpha a year
              </th>
              <th className="num">Std error</th>
              <th className="num">Returns</th>
            </tr>
          </thead>
          <tbody>
            {studies.flatMap((study, i) =>
              [
                {
                  key: "full",
                  label: "All history",
                  estimate: study.full,
                  needs: MIN_BETA_OBSERVATIONS,
                },
                ...study.windows.map((item) => ({
                  key: String(item.window),
                  label: `Last ${windowLabel(item.window, config.interval)}`,
                  estimate: item.estimate,
                  needs: item.window,
                })),
              ].map((row, index) => (
                <tr
                  key={`${study.symbol}-${row.key}`}
                  data-first={index === 0 || undefined}
                >
                  <th scope="row">
                    {index === 0 ? (
                      <>
                        <Swatch index={slots[i]} />
                        {study.symbol}
                      </>
                    ) : (
                      <span className="sr-only">{study.symbol}</span>
                    )}
                  </th>
                  <td>
                    {row.label}
                    {row.estimate ? (
                      <small className="muted">
                        {" "}
                        from {fullDate(row.estimate.from)}
                      </small>
                    ) : null}
                  </td>
                  {row.estimate ? (
                    <EstimateCells
                      estimate={row.estimate}
                      adjusted={config.adjusted}
                    />
                  ) : (
                    <td colSpan={8} className="muted">
                      No estimate: {study.returns.length} returns, needs{" "}
                      {row.needs}
                    </td>
                  )}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function BetaCellView({
  estimate,
  observations,
  adjusted,
}: {
  estimate: BetaEstimate | null;
  observations: number;
  adjusted: boolean;
}) {
  return (
    <td
      className="num"
      title={
        estimate
          ? `Raw ${fixed(estimate.beta)}, adjusted ${fixed(estimate.adjustedBeta)}, 95% range of raw ${range(estimate)}, R² ${fixed(estimate.r2)}`
          : `Needs ${MIN_BETA_OBSERVATIONS} returns`
      }
    >
      <strong>
        {fixed(adjusted ? estimate?.adjustedBeta : estimate?.beta)}
      </strong>
      <small
        className={
          observations < THIN_BETA_OBSERVATIONS ? "beta-thin" : "muted"
        }
      >
        {observations} returns
      </small>
    </td>
  );
}

function CrossTable({
  title,
  studies,
  slots,
  rows,
  note,
  adjusted,
}: {
  title: string;
  studies: BenchmarkStudy[];
  slots: number[];
  rows: {
    label: string;
    current?: boolean;
    cell: (study: BenchmarkStudy) => {
      estimate: BetaEstimate | null;
      observations: number;
    };
  }[];
  note: string;
  adjusted: boolean;
}) {
  return (
    <section className="term-block">
      <h3>{title}</h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table beta-grid">
          <thead>
            <tr>
              <th aria-label="Row" />
              {studies.map((study, i) => (
                <th key={study.symbol} className="num">
                  <Swatch index={slots[i]} />
                  {study.symbol}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} data-current={row.current || undefined}>
                <th scope="row">{row.label}</th>
                {studies.map((study) => (
                  <BetaCellView
                    key={study.symbol}
                    {...row.cell(study)}
                    adjusted={adjusted}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="term-source">{note}</p>
    </section>
  );
}

function exportStudy(
  ticker: string,
  studies: BenchmarkStudy[],
  config: BetaConfig,
) {
  const row = (
    study: BenchmarkStudy,
    sample: string,
    interval: BetaInterval,
    estimate: BetaEstimate | null,
    observations: number,
  ) => ({
    security: ticker,
    benchmark: study.symbol,
    interval: betaIntervalLabels[interval],
    sample,
    beta: estimate?.beta,
    adjusted_beta: estimate?.adjustedBeta,
    low_95: estimate?.low,
    high_95: estimate?.high,
    r2: estimate?.r2,
    correlation: estimate?.correlation,
    alpha_annual_percent: estimate?.alpha,
    standard_error: estimate?.standardError,
    residual_volatility_percent: estimate?.residualVolatility,
    observations,
    from: estimate
      ? new Date(estimate.from * 1000).toISOString().slice(0, 10)
      : null,
    to: estimate
      ? new Date(estimate.to * 1000).toISOString().slice(0, 10)
      : null,
  });
  downloadCsv(
    studies.flatMap((study) => [
      ...study.windows.map((item) =>
        row(
          study,
          `last ${item.window} returns`,
          config.interval,
          item.estimate,
          Math.min(item.window, study.returns.length),
        ),
      ),
      row(study, "up market", config.interval, study.up, study.upObservations),
      row(
        study,
        "down market",
        config.interval,
        study.down,
        study.downObservations,
      ),
      ...study.byInterval.map((item) =>
        row(
          study,
          `${config.years}Y history`,
          item.interval,
          item.estimate,
          item.observations,
        ),
      ),
    ]),
    `${ticker}-beta`,
  );
}

function useSectorFund(ticker: string) {
  const { data } = useSWR<{ profiles: HoldingProfile[] }>(
    ticker.startsWith("^")
      ? null
      : `/api/profiles?${new URLSearchParams({ symbols: ticker })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 0 },
  );
  const sector = data?.profiles[0]?.sector;
  const fund = sector ? sectorFunds[sector] : undefined;
  return sector && fund
    ? { symbol: fund, label: `${fund} ${sector}` }
    : undefined;
}

/** Beta against up to four benchmarks, every choice live and savable as the default. */
export function BetaStudio({
  ticker,
  config: saved,
  saveConfig,
}: {
  ticker: string;
  config: BetaConfig;
  saveConfig: (next: BetaConfig) => Promise<void>;
}) {
  const [draft, setDraft] = useState<BetaConfig | null>(null);
  const [saving, setSaving] = useState(false);
  if (draft && sameBetaConfig(draft, saved)) setDraft(null);
  const config = draft ?? saved;
  const { benchmarks, interval, years, windows, displays, adjusted } = config;
  const change = (patch: Partial<BetaConfig>) =>
    setDraft({ ...config, ...patch });

  const { data, error, isLoading, isValidating, mutate } = useHistory(
    [ticker, ...benchmarks.filter((symbol) => symbol !== ticker)],
    years,
  );
  const sector = useSectorFund(ticker);
  const home = homeIndex[ticker.split(".")[1] ?? ""];
  const suggestions = [
    ...(sector ? [sector] : []),
    ...[home, "^GSPC", "^NDX", "^RUT", "^STOXX50E", "ACWI"].flatMap((symbol) =>
      symbol ? [{ symbol, label: names[symbol] ?? symbol }] : [],
    ),
  ]
    .filter(
      (item, index, all) =>
        !benchmarks.includes(item.symbol) &&
        item.symbol !== ticker &&
        all.findIndex((other) => other.symbol === item.symbol) === index,
    )
    .slice(0, 5);

  const { studies, slots, apart } = useMemo(() => {
    const series = new Map(
      data?.series.map((item) => [item.symbol, item.points]),
    );
    const security = series.get(ticker) ?? [];
    const found = benchmarks.flatMap((symbol, slot) => {
      const points = series.get(symbol);
      return points && security.length ? [{ symbol, slot, points }] : [];
    });
    return {
      studies: found.map((item) =>
        benchmarkStudy(security, item, { interval, windows }),
      ),
      slots: found.map((item) => item.slot),
      apart: found
        .filter((item) => asynchronous(security, item.points))
        .map((item) => item.symbol),
    };
  }, [data, ticker, benchmarks, interval, windows]);

  const missing = isValidating ? [] : (data?.missing ?? []);
  const loadingSymbols = isValidating
    ? benchmarks.filter(
        (symbol) => !data?.series.some((item) => item.symbol === symbol),
      )
    : [];
  const fewest = studies.length
    ? Math.min(...studies.map((study) => study.returns.length))
    : null;
  const thin = fewest != null && fewest < THIN_BETA_OBSERVATIONS;
  const enough = historyYears.find(
    (option) =>
      option > years && option >= yearsFor(interval, THIN_BETA_OBSERVATIONS),
  );

  return (
    <div className="term-stack beta-studio">
      <ConfigBar
        ticker={ticker}
        config={config}
        change={change}
        missing={missing}
        suggestions={suggestions}
        actions={
          <>
            <Button
              size="sm"
              disabled={!draft || saving}
              onClick={() => {
                setSaving(true);
                void saveConfig(config).finally(() => setSaving(false));
              }}
            >
              {saving ? "Saving" : "Save as default"}
            </Button>
            {draft ? (
              <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                Discard changes
              </Button>
            ) : null}
            {!sameBetaConfig(config, defaultBetaConfig) ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft(defaultBetaConfig)}
              >
                Reset to standard
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              disabled={!studies.length}
              onClick={() => exportStudy(ticker, studies, config)}
            >
              Export CSV
            </Button>
          </>
        }
      />
      {error && !data ? (
        <Failure error={error} retry={() => void mutate()} />
      ) : isLoading && !data ? (
        <Loading message="Loading history" />
      ) : !studies.length && !loadingSymbols.length ? (
        <Empty title="No price history to compare">
          Try another benchmark or a longer history.
        </Empty>
      ) : (
        <>
          {error ? <Failure error={error} retry={() => void mutate()} /> : null}
          {loadingSymbols.length ? (
            <p className="term-source" role="status">
              Loading {loadingSymbols.join(", ")}
            </p>
          ) : null}
          {thin ? (
            <p className="beta-warning" role="status">
              <strong>
                Only {fewest} {spanWord(interval)} returns in {years}{" "}
                {years === 1 ? "year" : "years"}.
              </strong>{" "}
              {fewest < MIN_BETA_OBSERVATIONS
                ? `A beta needs at least ${MIN_BETA_OBSERVATIONS}, so none is shown.`
                : "The estimate is loose: read the 95% range, not the single number."}
              {enough ? (
                <button
                  type="button"
                  className="beta-suggest"
                  onClick={() => change({ years: enough })}
                >
                  Use {enough} years
                </button>
              ) : null}
            </p>
          ) : null}
          {apart.length && betaIntervalDays[interval] === 1 ? (
            <p className="beta-warning">
              <strong>
                {ticker} and {apart.join(", ")} trade at different hours.
              </strong>{" "}
              Daily beta usually reads too low; weekly returns fix most of it.
              <button
                type="button"
                className="beta-suggest"
                onClick={() => change({ interval: "1wk" })}
              >
                Use weekly
              </button>
            </p>
          ) : null}
          {displays.includes("table") ? (
            <EstimateTable studies={studies} slots={slots} config={config} />
          ) : null}
          {displays.includes("rolling") ? (
            <div className="beta-charts" data-count={windows.length}>
              {windows
                .toSorted((a, b) => a - b)
                .map((window) => (
                  <RollingChart
                    key={window}
                    studies={studies}
                    slots={slots}
                    window={window}
                    config={config}
                  />
                ))}
            </div>
          ) : null}
          {displays.includes("scatter") || displays.includes("residual") ? (
            <div
              className="beta-charts"
              data-count={
                (displays.includes("scatter") ? studies.length : 0) +
                (displays.includes("residual") ? 1 : 0)
              }
            >
              {displays.includes("scatter")
                ? studies.map((study, i) => (
                    <ScatterPlot
                      key={study.symbol}
                      study={study}
                      slot={slots[i]}
                      ticker={ticker}
                    />
                  ))
                : null}
              {displays.includes("residual") ? (
                <ResidualChart studies={studies} slots={slots} years={years} />
              ) : null}
            </div>
          ) : null}
          {displays.includes("table") ? (
            <div className="beta-charts" data-count={2}>
              <CrossTable
                title="Beta by return interval"
                studies={studies}
                slots={slots}
                adjusted={adjusted}
                rows={betaIntervals.map((key, index) => ({
                  label: betaIntervalLabels[key],
                  current: key === interval,
                  cell: (study) => study.byInterval[index],
                }))}
                note={`${years} ${years === 1 ? "year" : "years"} of history cut into back-to-back periods that never overlap. ${adjusted ? "Adjusted" : "Raw"} beta.`}
              />
              <CrossTable
                title="Up and down markets"
                studies={studies}
                slots={slots}
                adjusted={adjusted}
                rows={[
                  {
                    label: "Benchmark rose",
                    cell: (study) => ({
                      estimate: study.up,
                      observations: study.upObservations,
                    }),
                  },
                  {
                    label: "Benchmark fell",
                    cell: (study) => ({
                      estimate: study.down,
                      observations: study.downObservations,
                    }),
                  },
                ]}
                note={`Each ${spanWord(interval)} return sorted by whether the benchmark rose or fell.`}
              />
            </div>
          ) : null}
        </>
      )}
      <p className="term-source">
        Least squares on dividend- and split-adjusted closes, each in its own
        currency, on dates both traded. Yahoo Finance history.
      </p>
    </div>
  );
}
