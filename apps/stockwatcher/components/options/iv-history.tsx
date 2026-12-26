"use client";

import { type ReactNode, useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import useSWR from "swr";
import { useAlt } from "@/components/alt/market";
import { api, Empty, Failure, Loading } from "@/components/shared";
import type { OptionHistory } from "@/lib/alt/market/finviz-types";
import { defaultExpiry } from "@/lib/options-analytics";
import type { ExpiryHistory, OptionsSurface } from "@/lib/options-types";
import { amount, tone } from "@/lib/utils";
import { Choice } from "./chain";
import {
  axisTick,
  expiryLabel,
  Legend,
  Tip,
  vol,
  points as volPoints,
} from "./parts";

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const fullDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
/** Volatility points, never "-0.0". */
const pointChange = (value: number) => {
  const text = value.toFixed(1);
  return Number(text) === 0 ? "0.0" : value > 0 ? `+${text}` : text;
};
const DAY_MS = 86_400_000;
const colors = [
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-1)",
  "var(--chart-4)",
];
const shownTenors = ["30", "60", "90", "180"] as const;

export const useOptionHistory = (ticker: string) =>
  useAlt<OptionHistory>("options.history", { symbol: ticker, days: 365 });

type Series = { key: string; name: string; color: string; dashed?: boolean };
type Row = { time: number } & Record<string, number | null>;

/** Volatilities through time, as fractions, one line each. */
export function VolatilityLines({
  rows,
  series,
  signed = false,
}: {
  rows: Row[];
  series: Series[];
  /** Differences rather than levels: a zero line and signed points. */
  signed?: boolean;
}) {
  const format = (value: number | null) =>
    signed ? volPoints(value) : vol(value);
  return (
    <>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rows}
            margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="time"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={axisTick}
              tickFormatter={(value: number) => dayFormat.format(value)}
              minTickGap={50}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={44}
              domain={["auto", "auto"]}
              tick={axisTick}
              tickFormatter={(value: number) =>
                `${(value * 100).toFixed(signed ? 1 : 0)}${signed ? "" : "%"}`
              }
              axisLine={false}
              tickLine={false}
            />
            {signed ? (
              <ReferenceLine y={0} stroke="var(--strong-border)" />
            ) : null}
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = rows.find((item) => item.time === label);
                return active && row ? (
                  <Tip
                    title={dayFormat.format(row.time)}
                    rows={series.map((item) => ({
                      name: item.name,
                      value: format(row[item.key] ?? null),
                      color: item.color,
                    }))}
                  />
                ) : null;
              }}
            />
            {series.map((item) => (
              <Line
                key={item.key}
                dataKey={item.key}
                stroke={item.color}
                strokeDasharray={item.dashed ? "4 3" : undefined}
                strokeWidth={2}
                dot={rows.length < 3}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {series.length > 1 ? <Legend items={series} /> : null}
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="term-block term-stack">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** The observation on or before `days` calendar days ahead of the last one. */
function earlier(term: OptionHistory["term"], days: number) {
  const last = term.at(-1);
  if (!last) return undefined;
  const cutoff = Date.parse(last.date) - days * DAY_MS;
  return term.findLast((item) => Date.parse(item.date) <= cutoff);
}
const horizons = [
  ["1 day", 1],
  ["1 week", 7],
  ["1 month", 30],
  ["3 months", 85],
] as const;

function ChangeTable({ history }: { history: OptionHistory }) {
  const { term } = history;
  const last = term.at(-1);
  if (!last) return null;
  const tenors = Object.keys(last.iv)
    .filter((key) => last.iv[key] != null)
    .sort((a, b) => Number(a) - Number(b));
  return (
    <div className="desk-table-wrap">
      <table className="data-table term-table">
        <thead>
          <tr>
            <th>Horizon</th>
            <th className="num">IV</th>
            {horizons.map(([name]) => (
              <th key={name} className="num">
                {name}
              </th>
            ))}
            <th className="num">Low</th>
            <th className="num">High</th>
            <th className="num">Percentile</th>
          </tr>
        </thead>
        <tbody>
          {tenors.map((tenor) => {
            const now = last.iv[tenor] ?? 0;
            const values = term.flatMap((item) => item.iv[tenor] ?? []);
            const before = values.slice(0, -1);
            return (
              <tr key={tenor}>
                <td>{tenor} days</td>
                <td className="num">{vol(now)}</td>
                {horizons.map(([name, days]) => {
                  const then = earlier(term, days)?.iv[tenor];
                  const change = then == null ? null : (now - then) * 100;
                  return (
                    <td key={name} className="num">
                      {change == null ? "—" : pointChange(change)}
                    </td>
                  );
                })}
                <td className="num">{vol(Math.min(...values))}</td>
                <td className="num">{vol(Math.max(...values))}</td>
                <td className="num">
                  {before.length < 19
                    ? "—"
                    : `${((before.filter((value) => value < now).length / before.length) * 100).toFixed(0)}%`}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TermThenAndNow({ history }: { history: OptionHistory }) {
  const { term } = history;
  const curves = [
    { name: "Latest", day: term.at(-1) },
    ...horizons.slice(1).map(([name, days]) => ({
      name: `${name} ago`,
      day: earlier(term, days),
    })),
  ].flatMap(({ name, day }) => (day ? [{ name, day }] : []));
  if (curves.length < 2) return <Empty title="One session recorded so far" />;
  const rows = Object.keys(curves[0].day.iv)
    .map(Number)
    .sort((a, b) => a - b)
    .map((tenor) => ({
      tenor,
      ...Object.fromEntries(
        curves.map(({ name, day }) => [name, day.iv[String(tenor)] ?? null]),
      ),
    }));
  const shades = [100, 70, 45, 28];
  const color = (index: number) =>
    index === 0
      ? "var(--term-header)"
      : `color-mix(in srgb, var(--foreground) ${shades[index]}%, var(--background))`;
  return (
    <>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="tenor"
              type="number"
              scale="sqrt"
              domain={["dataMin", "dataMax"]}
              ticks={rows.map((row) => row.tenor)}
              tick={axisTick}
              tickFormatter={(value: number) => `${value}d`}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={44}
              domain={["auto", "auto"]}
              tick={axisTick}
              tickFormatter={(value: number) => `${(value * 100).toFixed(0)}%`}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) =>
                active && typeof label === "number" ? (
                  <Tip
                    title={`${label} days`}
                    rows={curves.map(({ name, day }, index) => ({
                      name: `${name} (${dayFormat.format(Date.parse(day.date))})`,
                      value: vol(day.iv[String(label)]),
                      color: color(index),
                    }))}
                  />
                ) : null
              }
            />
            {curves.map(({ name }, index) => (
              <Line
                key={name}
                dataKey={name}
                stroke={color(index)}
                strokeWidth={index === 0 ? 2.4 : 1.8}
                dot={
                  index === 0
                    ? { r: 2.5, strokeWidth: 0, fill: color(0) }
                    : false
                }
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={curves.map(({ name }, index) => ({ name, color: color(index) }))}
      />
    </>
  );
}

/** One listed expiry over the past year, which horizons cannot show: it only gets nearer. */
export function ExpiryHistoryChart({ surface }: { surface: OptionsSurface }) {
  const usable = surface.terms.filter((term) => term.daysToExpiry >= 7);
  const [expiry, setExpiry] = useState(
    () => defaultExpiry(usable)?.expiry ?? "",
  );
  const state = useSWR<ExpiryHistory>(
    expiry
      ? `/api/options/history?${new URLSearchParams({ symbol: surface.symbol, expiry })}`
      : null,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1, keepPreviousData: true },
  );
  const rows: Row[] = useMemo(
    () =>
      (state.data?.points ?? []).map((point) => ({
        time: Date.parse(point.date),
        iv: point.iv,
        skew: point.skew,
      })),
    [state.data],
  );
  const first = state.data?.points[0];
  const last = state.data?.points.at(-1);
  if (!usable.length) return null;
  return (
    <Section title="One expiry over the past year">
      <div className="opt-filters">
        <Choice
          label="Expiry"
          value={expiry}
          options={usable.map(
            (term) =>
              [
                term.expiry,
                `${expiryLabel(term.expiry)} (${term.daysToExpiry}d)`,
              ] as const,
          )}
          onChange={setExpiry}
        />
        {first && last ? (
          <span className="muted">
            {vol(first.iv)} on {fullDate.format(Date.parse(first.date))} with{" "}
            {surface.symbol} at {amount(first.spot)}, {vol(last.iv)} on{" "}
            {fullDate.format(Date.parse(last.date))}
          </span>
        ) : null}
      </div>
      {state.error && !state.data ? (
        <Failure error={state.error} retry={() => void state.mutate()} />
      ) : !state.data ? (
        <Loading message="Rebuilding a year of this expiry" />
      ) : rows.length < 3 ? (
        <Empty title="This expiry has too short a trading history" />
      ) : (
        <div aria-busy={state.isValidating}>
          <VolatilityLines
            rows={rows}
            series={[
              {
                key: "iv",
                name: "At-the-money IV",
                color: "var(--term-header)",
              },
              {
                key: "skew",
                name: "Skew, 5% below less 5% above",
                color: "var(--chart-3)",
                dashed: true,
              },
            ]}
          />
        </div>
      )}
      <p className="term-source">
        Solved from the daily trades of the strikes {surface.symbol} has
        crossed, always at that day&apos;s spot. It shows how the market priced
        this same date as it came closer.
      </p>
    </Section>
  );
}

export function VolatilityOverTime({ ticker }: { ticker: string }) {
  const state = useOptionHistory(ticker);
  const history = state.data?.data;
  const rows: Row[] = useMemo(
    () =>
      (history?.term ?? []).map((item) => ({
        time: Date.parse(item.date),
        ...Object.fromEntries(
          shownTenors.map((tenor) => [tenor, item.iv[tenor] ?? null]),
        ),
      })),
    [history],
  );
  if (state.error && !history)
    return (
      <Section title="Volatility by horizon">
        <Failure error={state.error} retry={state.retry} />
      </Section>
    );
  if (!history) return <Loading message="Loading volatility by horizon" />;
  const skew: Row[] = history.skew.map((item) => ({
    time: Date.parse(item.date),
    skew30: item.skew30,
    skew90: item.skew90,
  }));
  const own = history.sessions.filter((day) => day.callVolume + day.putVolume);
  return (
    <>
      <Section title="Volatility by horizon">
        <VolatilityLines
          rows={rows}
          series={shownTenors.map((tenor, index) => ({
            key: tenor,
            name: `${tenor} days`,
            color: colors[index],
          }))}
        />
        <ChangeTable history={history} />
        <p className="term-source">
          Changes are in volatility points. {history.term.length} sessions from{" "}
          {history.source === "archive"
            ? "our own readings of the whole chain after each close"
            : "AlphaQuery; our own readings take over once they cover more days"}
          . Low, high and percentile cover those sessions only.
        </p>
      </Section>
      <div className="quant-split opt-split-charts">
        <Section title="Term structure, then and now">
          <TermThenAndNow history={history} />
        </Section>
        <Section title="Skew over time">
          {skew.length > 2 ? (
            <VolatilityLines
              rows={skew}
              signed
              series={[
                { key: "skew30", name: "30 days", color: "var(--chart-2)" },
                { key: "skew90", name: "90 days", color: "var(--chart-1)" },
              ]}
            />
          ) : (
            <Empty title="No skew history for this ticker" />
          )}
          <p className="term-source">
            Volatility at lower strikes less that at higher ones, from
            AlphaQuery. Higher means more paid for protection.
          </p>
        </Section>
      </div>
      {own.length > 1 ? (
        <Section title="Activity by session">
          <div className="desk-table-wrap">
            <table className="data-table term-table">
              <thead>
                <tr>
                  <th>Session</th>
                  <th className="num">Close</th>
                  <th className="num">30-day IV</th>
                  <th className="num">Put/call volume</th>
                  <th className="num">Put/call OI</th>
                  <th className="num">Net gamma per 1%</th>
                </tr>
              </thead>
              <tbody>
                {own
                  .slice(-15)
                  .toReversed()
                  .map((day) => (
                    <tr key={day.date}>
                      <td>{dayFormat.format(Date.parse(day.date))}</td>
                      <td className="num">{amount(day.spot)}</td>
                      <td className="num">{vol(day.iv["30"])}</td>
                      <td className="num">
                        {day.callVolume
                          ? (day.putVolume / day.callVolume).toFixed(2)
                          : "—"}
                      </td>
                      <td className="num">
                        {day.callOpenInterest
                          ? (
                              day.putOpenInterest / day.callOpenInterest
                            ).toFixed(2)
                          : "—"}
                      </td>
                      <td className={`num ${tone(day.gamma)}`}>
                        ${(day.gamma / 1e6).toFixed(0)}M
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}
    </>
  );
}
