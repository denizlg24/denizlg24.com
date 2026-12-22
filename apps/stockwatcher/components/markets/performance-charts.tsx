"use client";

import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import useSWR from "swr";
import { useHistory } from "@/components/security/quant";
import { api, Change, Empty, Failure, Loading } from "@/components/shared";
import type { MarketSeries } from "@/lib/models";
import { type RebasedPoint, rebase, windowStart } from "@/lib/rebase";
import type { PerformanceWindow } from "@/lib/universe";
import { percent, tone } from "@/lib/utils";

export type ChartItem = { symbol: string; label: string; detail: string };
type Series = ChartItem & {
  points: RebasedPoint[];
  last: number;
  /** First day of a stock listed after the window began; its return is not the window's. */
  since?: string;
};

const LATE_SECONDS = 7 * 86_400;

const intradayRange = { "1D": "1D", "1W": "5D" } as const;
const isIntraday = (
  window: PerformanceWindow,
): window is keyof typeof intradayRange => window === "1D" || window === "1W";

/** Percent moves of up to 12 symbols over a window: intraday bars for a day or a week, daily closes beyond. */
function useSeries(items: ChartItem[], window: PerformanceWindow) {
  const symbols = items.map((item) => item.symbol);
  const intraday = isIntraday(window);
  const daily = useHistory(intraday ? [] : symbols, 1.1);
  const bars = useSWR<{ symbol: string; data: MarketSeries }[], Error>(
    intraday && symbols.length
      ? `intraday:${window}:${symbols.join(",")}`
      : null,
    async () => {
      const range = isIntraday(window) ? intradayRange[window] : "1D";
      const settled = await Promise.allSettled(
        symbols.map(async (symbol) => ({
          symbol,
          data: await api<MarketSeries>(
            `/api/market?${new URLSearchParams({ symbol, range })}`,
          ),
        })),
      );
      const loaded = settled.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      if (!loaded.length)
        throw new Error("No intraday prices came back. Try again shortly.");
      return loaded;
    },
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  const series = items.flatMap((item): Series[] => {
    let points: RebasedPoint[] = [];
    let since: string | undefined;
    if (isIntraday(window)) {
      const found = bars.data?.find((entry) => entry.symbol === item.symbol);
      points = rebase(
        found?.data.points ?? [],
        undefined,
        window === "1D" ? found?.data.quote?.previous : undefined,
      );
    } else {
      const found = daily.data?.series.find(
        (entry) => entry.symbol === item.symbol,
      );
      const start = windowStart(window);
      points = rebase(found?.points ?? [], start);
      const first = points[0]?.time;
      if (first && first - Date.parse(start) / 1000 > LATE_SECONDS)
        since = `since ${dayTick.format(first * 1000)}`;
    }
    const last = points.at(-1);
    return points.length > 1 && last
      ? [{ ...item, points, last: last.value, since }]
      : [];
  });
  const source = intraday ? bars : daily;
  return {
    series,
    missing: items.filter(
      (item) => !series.some((entry) => entry.symbol === item.symbol),
    ),
    // Daily data keeps the previous symbols while new ones load.
    loading:
      source.isLoading ||
      (!series.length && source.isValidating && !source.error),
    error: source.error,
    retry: () => void source.mutate(),
  };
}

const dayTick = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const clockTick = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});
const fullTick = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };
const colors = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];
const wholePercent = (value: number) =>
  `${value > 0 ? "+" : ""}${Math.abs(value) < 5 ? Number(value.toFixed(1)) : Math.round(value)}%`;

/** Lowest and highest move, always spanning zero. */
const extent = (series: Series[]): [number, number] =>
  series
    .flatMap((item) => item.points)
    .reduce<[number, number]>(
      ([low, high], { value }) => [Math.min(low, value), Math.max(high, value)],
      [0, 0],
    );

function Multiple({
  item,
  domain,
  stamp,
  select,
}: {
  item: Series;
  domain?: [number, number];
  stamp: Intl.DateTimeFormat;
  select: (item: ChartItem) => void;
}) {
  const color = item.last < 0 ? "var(--loss)" : "var(--gain)";
  const own = extent([item]);
  return (
    <li>
      <button type="button" onClick={() => select(item)}>
        <strong>{item.label}</strong>
        <span className="muted">{item.since ?? item.detail}</span>
        <Change value={item.last} />
      </button>
      <div className="multiple-chart">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart
            data={item.points}
            margin={{ top: 7, right: 0, bottom: 7, left: 0 }}
          >
            <YAxis
              hide={domain !== undefined}
              domain={domain ?? own}
              ticks={[
                0,
                ...own.filter(
                  (value) => Math.abs(value) > (own[1] - own[0]) * 0.2,
                ),
              ]}
              interval={0}
              width={44}
              orientation="right"
              axisLine={false}
              tickLine={false}
              tick={axisTick}
              tickFormatter={wholePercent}
            />
            <XAxis dataKey="time" hide />
            <ReferenceLine y={0} stroke="var(--strong-border)" />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)" }}
              isAnimationActive={false}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="chart-tip">
                    <span className="tip-row">
                      {stamp.format(Number(label) * 1000)}
                      <b className={tone(Number(payload[0].value))}>
                        {percent(Number(payload[0].value))}
                      </b>
                    </span>
                  </div>
                ) : null
              }
            />
            <Area
              dataKey="value"
              type="linear"
              stroke={color}
              strokeWidth={1.4}
              fill={color}
              fillOpacity={0.16}
              baseValue={0}
              dot={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </li>
  );
}

function Overlay({
  series,
  window,
}: {
  series: Series[];
  window: PerformanceWindow;
}) {
  const [chosen, setChosen] = useState<string[] | null>(null);
  const ranked = series.toSorted((a, b) => b.last - a.last);
  const automatic =
    ranked.length <= 4
      ? ranked
      : [ranked[0], ranked[1], ranked.at(-2), ranked.at(-1)].filter(
          (item) => item !== undefined,
        );
  const lit =
    chosen?.filter((symbol) => series.some((item) => item.symbol === symbol)) ??
    automatic.map((item) => item.symbol);
  const colorOf = (symbol: string) => {
    const index = lit.indexOf(symbol);
    return index < 0 ? undefined : colors[index];
  };
  const data = useMemo(() => {
    const rows = new Map<number, Record<string, number>>();
    for (const item of series)
      for (const point of item.points) {
        const row = rows.get(point.time) ?? { time: point.time };
        row[item.symbol] = point.value;
        rows.set(point.time, row);
      }
    return [...rows.values()].sort((a, b) => a.time - b.time);
  }, [series]);
  const tick = window === "1D" ? clockTick : dayTick;
  const stamp = isIntraday(window) ? fullTick : dayTick;
  return (
    <div className="rebased">
      <div className="rebased-chart">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <LineChart
            data={data}
            margin={{ top: 8, right: 0, bottom: 0, left: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <ReferenceLine y={0} stroke="var(--strong-border)" />
            <XAxis
              dataKey="time"
              tickFormatter={(time: number) => tick.format(time * 1000)}
              axisLine={{ stroke: "var(--strong-border)" }}
              tickLine={false}
              minTickGap={48}
              height={24}
              tick={axisTick}
            />
            <YAxis
              width={46}
              orientation="right"
              axisLine={false}
              tickLine={false}
              tick={axisTick}
              tickFormatter={wholePercent}
            />
            <Tooltip
              cursor={{ stroke: "var(--muted-foreground)" }}
              isAnimationActive={false}
              content={({ active, payload, label }) =>
                active && payload?.length ? (
                  <div className="chart-tip">
                    <strong>{stamp.format(Number(label) * 1000)}</strong>
                    {payload
                      .filter((entry) => lit.includes(String(entry.dataKey)))
                      .sort((a, b) => Number(b.value) - Number(a.value))
                      .map((entry) => (
                        <span key={String(entry.dataKey)} className="tip-row">
                          <i style={{ background: entry.color }} />
                          {
                            series.find((item) => item.symbol === entry.dataKey)
                              ?.label
                          }
                          <b className={tone(Number(entry.value))}>
                            {percent(Number(entry.value))}
                          </b>
                        </span>
                      ))}
                  </div>
                ) : null
              }
            />
            {series
              .toSorted((a, b) => lit.indexOf(a.symbol) - lit.indexOf(b.symbol))
              .map((item) => {
                const color = colorOf(item.symbol);
                return (
                  <Line
                    key={item.symbol}
                    dataKey={item.symbol}
                    type="linear"
                    stroke={color ?? "var(--strong-border)"}
                    strokeWidth={color ? 1.8 : 1}
                    dot={false}
                    activeDot={color ? { r: 3 } : false}
                    connectNulls
                    isAnimationActive={false}
                  />
                );
              })}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ul className="rebased-legend" aria-label="Highlighted lines">
        {ranked.map((item) => {
          const color = colorOf(item.symbol);
          return (
            <li key={item.symbol}>
              <button
                type="button"
                aria-pressed={color !== undefined}
                disabled={!color && lit.length >= colors.length}
                onClick={() =>
                  setChosen(
                    color
                      ? lit.filter((symbol) => symbol !== item.symbol)
                      : [...lit, item.symbol],
                  )
                }
              >
                <i style={{ background: color ?? "var(--strong-border)" }} />
                <span>
                  {item.label}
                  {item.since ? <small> {item.since}</small> : null}
                </span>
                <Change value={item.last} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One rebased chart of every line, then an area chart for each. */
export function PerformanceCharts({
  items,
  window,
  select,
  shared,
}: {
  items: ChartItem[];
  window: PerformanceWindow;
  select: (item: ChartItem) => void;
  /** One scale across the small charts, so their heights compare. */
  shared: boolean;
}) {
  const { series, missing, loading, error, retry } = useSeries(items, window);
  if (error && !series.length) return <Failure error={error} retry={retry} />;
  if (loading) return <Loading message="Loading price history" />;
  if (!series.length)
    return (
      <Empty title="No price history">Nothing came back for this window.</Empty>
    );
  const domain = extent(series);
  return (
    <div className="mkt-charts">
      {series.length > 1 ? <Overlay series={series} window={window} /> : null}
      <ul className="multiples">
        {series.map((item) => (
          <Multiple
            key={item.symbol}
            item={item}
            domain={shared ? domain : undefined}
            stamp={isIntraday(window) ? fullTick : dayTick}
            select={select}
          />
        ))}
      </ul>
      {missing.length ? (
        <p className="term-source">
          No prices for {missing.map((item) => item.symbol).join(", ")}
        </p>
      ) : null}
    </div>
  );
}
