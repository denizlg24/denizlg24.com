"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { dateLabel, Segment, useAlt } from "@/components/alt/market";
import { useHistory } from "@/components/security/quant";
import { Empty, Failure, Loading } from "@/components/shared";
import type { IvHistory } from "@/lib/alt/market/finviz-types";
import { rollingVolatility } from "@/lib/analytics";
import { downloadCsv } from "@/lib/export";
import { ivRank, MIN_RANK_OBSERVATIONS } from "@/lib/greeks";
import { SmileChart, TermStructure } from "./charts";
import { ExpiryHistoryChart, VolatilityOverTime } from "./iv-history";
import {
  axisTick,
  HeaderSource,
  isMissing,
  Legend,
  OptionsError,
  points,
  QuoteNote,
  Stat,
  Tip,
  useSurface,
  vol,
} from "./parts";
import { VolatilityHeatmap } from "./surface";

const ranges = [
  ["1M", "1M"],
  ["3M", "3M"],
  ["6M", "6M"],
  ["1Y", "1Y"],
] as const;
type RangeKey = (typeof ranges)[number][0];
const monthsBack: Record<RangeKey, number> = {
  "1M": 1,
  "3M": 3,
  "6M": 6,
  "1Y": 12,
};
const sourceNames: Record<IvHistory["points"][number]["source"], string> = {
  archive: "our own daily readings",
  alphaquery: "AlphaQuery",
  cboe: "Cboe",
};
const IV = "var(--term-header)";
const RV30 = "var(--chart-3)";
const RV20 = "var(--muted-foreground)";
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const isoDay = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 10);

export const useIvHistory = (ticker: string) =>
  useAlt<IvHistory>("options.iv", { symbol: ticker, days: 365 });

export function ImpliedVolatilityView({ ticker }: { ticker: string }) {
  const [range, setRange] = useState<RangeKey>("6M");
  const surface = useSurface(ticker);
  const iv = useIvHistory(ticker);
  const prices = useHistory([ticker], 2);
  const missing = isMissing(surface.error);

  const history = useMemo(() => iv.data?.data.points ?? [], [iv.data]);
  const rows = useMemo(() => {
    const closes = prices.data?.series[0]?.points ?? [];
    const rv20 = rollingVolatility(closes, 20);
    const rv30 = rollingVolatility(closes, 30);
    const byDay = new Map<
      string,
      {
        time: number;
        date: string;
        iv: number | null;
        rv20: number | null;
        rv30: number | null;
      }
    >();
    closes.forEach((point, index) => {
      const date = isoDay(point.time);
      byDay.set(date, {
        time: Date.parse(date),
        date,
        iv: null,
        rv20: rv20[index].value,
        rv30: rv30[index].value,
      });
    });
    for (const point of history)
      byDay.set(point.date, {
        time: Date.parse(point.date),
        date: point.date,
        rv20: byDay.get(point.date)?.rv20 ?? null,
        rv30: byDay.get(point.date)?.rv30 ?? null,
        iv: point.iv * 100,
      });
    const start = new Date();
    start.setUTCMonth(start.getUTCMonth() - monthsBack[range]);
    return [...byDay.values()]
      .filter((row) => row.time >= start.getTime())
      .sort((a, b) => a.time - b.time);
  }, [prices.data, history, range]);

  const rank = useMemo(() => ivRank(history), [history]);
  const latest = history.at(-1);
  const current = latest?.iv ?? surface.data?.iv30 ?? null;
  const lastRealised = rows.findLast((row) => row.rv30 != null);
  const spread =
    current != null && lastRealised?.rv30 != null
      ? current - lastRealised.rv30 / 100
      : null;
  const sources = [...new Set(history.map((point) => point.source))].map(
    (source) => sourceNames[source],
  );

  if (missing && surface.error)
    return (
      <OptionsError
        error={surface.error}
        ticker={ticker}
        retry={() => void surface.mutate()}
      />
    );
  return (
    <div className="term-stack opt">
      <div className="term-toolbar">
        <Segment
          label="Range"
          value={range}
          onChange={setRange}
          options={ranges}
        />
        <button
          type="button"
          className="chip"
          disabled={!rows.length}
          onClick={() =>
            downloadCsv(
              rows.map((row) => ({
                date: row.date,
                impliedVolatility30: row.iv,
                realised20: row.rv20,
                realised30: row.rv30,
              })),
              `${ticker}-IVOL`,
            )
          }
        >
          Export CSV
        </button>
      </div>
      <dl className="quant-stats opt-stats">
        <Stat
          label="30-day IV"
          value={vol(current)}
          sub={latest ? dayFormat.format(Date.parse(latest.date)) : undefined}
        />
        <Stat
          label="30D realised"
          value={vol(
            lastRealised?.rv30 == null ? null : lastRealised.rv30 / 100,
          )}
        />
        <Stat
          label="IV less realised"
          value={points(spread)}
          hint="Positive when options price more movement than the stock has made"
        />
        <Stat
          label="IV rank"
          value={rank?.rank == null ? "—" : rank.rank.toFixed(0)}
          sub={rank ? `${rank.observations} days` : undefined}
          hint="Position between the sample's low (0) and high (100)"
        />
        <Stat
          label="IV percentile"
          value={rank ? `${rank.percentile.toFixed(0)}%` : "—"}
          sub={rank ? `${rank.observations} days` : undefined}
          hint="Share of earlier days with a lower 30-day IV"
        />
        <Stat
          label="IV range"
          value={rank ? `${vol(rank.low, 0)} – ${vol(rank.high, 0)}` : "—"}
        />
      </dl>
      {prices.isLoading && !rows.length ? (
        <Loading message="Loading volatility history" />
      ) : prices.error && !rows.length ? (
        <Failure error={prices.error} retry={() => void prices.mutate()} />
      ) : !rows.length ? (
        <Empty title="No volatility history in this range" />
      ) : (
        <>
          <div className="quant-chart">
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
                  tickFormatter={(value: number) => `${value.toFixed(0)}%`}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  isAnimationActive={false}
                  content={({ active, label }) => {
                    const row = rows.find((item) => item.time === label);
                    if (!active || !row) return null;
                    const value = (item: number | null) =>
                      vol(item == null ? null : item / 100);
                    return (
                      <Tip
                        title={dateLabel(row.date)}
                        rows={[
                          {
                            name: "30-day IV",
                            value: value(row.iv),
                            color: IV,
                          },
                          {
                            name: "30D realised",
                            value: value(row.rv30),
                            color: RV30,
                          },
                          {
                            name: "20D realised",
                            value: value(row.rv20),
                            color: RV20,
                          },
                        ]}
                      />
                    );
                  }}
                />
                <Line
                  dataKey="rv20"
                  stroke={RV20}
                  strokeDasharray="3 3"
                  strokeWidth={1.1}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="rv30"
                  stroke={RV30}
                  strokeWidth={1.4}
                  dot={false}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="iv"
                  stroke={IV}
                  strokeWidth={2.2}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legend
            items={[
              ...(history.length ? [{ name: "30-day IV", color: IV }] : []),
              { name: "30D realised", color: RV30 },
              { name: "20D realised", color: RV20, dashed: true },
            ]}
          />
        </>
      )}
      {iv.error && !iv.data ? (
        <div className="opt-note" role="note">
          IV history is unavailable: {iv.error.message}{" "}
          <button type="button" className="chip" onClick={iv.retry}>
            Retry
          </button>
        </div>
      ) : null}
      <p className="term-source">
        {history.length
          ? `30-day IV from ${sources.join(" and ")}: ${history.length} daily readings from ${dateLabel(history[0].date)} to ${dateLabel(latest?.date)}${iv.data?.stale ? ", stale because the last refresh failed" : ""}. ${
              rank
                ? `Rank and percentile use the ${rank.observations} readings since ${dateLabel(rank.from)}. `
                : `Rank and percentile need ${MIN_RANK_OBSERVATIONS} readings. `
            }`
          : ""}
        Realised volatility is annualised from Yahoo Finance daily closes over
        the last 20 and 30 sessions.
      </p>
      <VolatilityOverTime ticker={ticker} />
      {surface.error ? (
        <OptionsError
          error={surface.error}
          ticker={ticker}
          retry={() => void surface.mutate()}
        />
      ) : !surface.data ? (
        <Loading message="Loading every expiry" />
      ) : (
        <>
          <ExpiryHistoryChart surface={surface.data} />
          <QuoteNote header={surface.data} />
          <VolatilityHeatmap surface={surface.data} />
          <div className="quant-split opt-split-charts">
            <TermStructure surface={surface.data} />
            <SmileChart surface={surface.data} />
          </div>
          <HeaderSource header={surface.data} />
        </>
      )}
    </div>
  );
}
