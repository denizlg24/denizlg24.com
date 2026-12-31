"use client";

import { useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Segment } from "@/components/alt/market";
import { Figure, Outside, signedPercent } from "@/components/macro/chart";
import { Empty, Failure, Loading } from "@/components/shared";
import type { OptionsSurface } from "@/lib/options-types";
import { amount, tone } from "@/lib/utils";
import { axisTick, HeaderSource, money, Tip, useSurface } from "./parts";
import { GammaProfile, LevelsChart } from "./positioning";

const symbols = ["SPY", "QQQ", "IWM", "DIA"].map(
  (symbol) => [symbol, symbol] as const,
);
const charts = [
  ["strikes", "By strike"],
  ["levels", "Levels"],
  ["price", "By price"],
] as const;

/** Put gamma already comes negative: dealers are taken as short every put. */
function GammaByStrike({ surface }: { surface: OptionsSurface }) {
  const { spot, strikes, currency } = surface;
  const rows = strikes
    .filter((row) => Math.abs(row.strike / spot - 1) <= 0.08)
    .map((row) => ({
      strike: row.strike,
      gamma: row.callGamma + row.putGamma,
      call: row.callGamma,
      put: row.putGamma,
    }));
  if (!rows.some((row) => row.gamma))
    return <Empty title="No open interest near the price" />;
  const nearest = rows.reduce((best, row) =>
    Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best,
  );
  return (
    <div className="quant-chart">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <BarChart
          data={rows}
          margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
        >
          <CartesianGrid vertical={false} stroke="var(--rule)" />
          <XAxis
            dataKey="strike"
            tick={axisTick}
            minTickGap={28}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            orientation="right"
            width={56}
            tick={axisTick}
            tickFormatter={(value: number) => money(value, currency)}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            isAnimationActive={false}
            cursor={{ fill: "var(--muted)" }}
            content={({ active, label }) => {
              const row = rows.find((item) => item.strike === label);
              return active && row ? (
                <Tip
                  title={`Strike ${amount(row.strike)}`}
                  rows={[
                    { name: "Net per 1%", value: money(row.gamma, currency) },
                    { name: "Calls", value: money(row.call, currency) },
                    { name: "Puts", value: money(row.put, currency) },
                  ]}
                />
              ) : null;
            }}
          />
          <Bar dataKey="gamma" isAnimationActive={false} maxBarSize={14}>
            {rows.map((row) => (
              <Cell
                key={row.strike}
                fill={row.gamma < 0 ? "var(--loss)" : "var(--gain)"}
              />
            ))}
          </Bar>
          <ReferenceLine y={0} stroke="var(--strong-border)" />
          <ReferenceLine
            x={nearest.strike}
            stroke="var(--foreground)"
            strokeDasharray="2 3"
            label={{
              value: `Spot ${amount(spot)}`,
              position: "top",
              fill: "var(--foreground)",
              fontSize: 11,
            }}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function MarketGamma() {
  const [symbol, setSymbol] = useState("SPY");
  const [chart, setChart] = useState<(typeof charts)[number][0]>("strikes");
  const { data, error, mutate } = useSurface(symbol, true);
  const from = (value: number | null) =>
    value == null || !data
      ? undefined
      : `${signedPercent((value / data.spot - 1) * 100)} from spot`;
  return (
    <section className="section">
      <header className="section-head">
        <div>
          <h2>Dealer gamma</h2>
          <p>
            Where hedging by options dealers slows the market down or speeds it
            up
          </p>
        </div>
        <div className="row-actions">
          <Segment
            label="Fund"
            value={symbol}
            options={symbols}
            onChange={setSymbol}
          />
          <Segment
            label="Gamma chart"
            value={chart}
            options={charts}
            onChange={setChart}
          />
        </div>
      </header>
      {data ? (
        <>
          <div className="stat-row">
            <Figure
              lead
              label="Net gamma per 1% move"
              value={money(data.positioning.gamma, data.currency)}
              tone={tone(data.positioning.gamma)}
              sub={
                data.positioning.gamma < 0
                  ? "dealers add to moves"
                  : "dealers lean against moves"
              }
            />
            <Figure
              label="Gamma flip"
              value={amount(data.positioning.flip)}
              sub={from(data.positioning.flip)}
            />
            <Figure
              label="Call wall"
              value={amount(data.positioning.callWall)}
              sub={from(data.positioning.callWall)}
            />
            <Figure
              label="Put wall"
              value={amount(data.positioning.putWall)}
              sub={from(data.positioning.putWall)}
            />
            <Figure
              label="Max pain"
              value={amount(data.maxPain)}
              sub={from(data.maxPain)}
            />
          </div>
          {chart === "strikes" ? <GammaByStrike surface={data} /> : null}
          {chart === "levels" ? (
            <LevelsChart surface={data} title={null} />
          ) : null}
          {chart === "price" ? (
            <GammaProfile surface={data} title={null} />
          ) : null}
          <HeaderSource header={data}>
            An estimate that takes dealers as long every call and short every
            put. Compare{" "}
            <Outside
              href={`https://algoxflow.com/gex?t=${encodeURIComponent(symbol)}`}
            >
              AlgoX
            </Outside>
            .
          </HeaderSource>
        </>
      ) : error ? (
        <Failure error={error} retry={() => void mutate()} />
      ) : (
        <Loading message={`Loading ${symbol} options`} />
      )}
    </section>
  );
}
