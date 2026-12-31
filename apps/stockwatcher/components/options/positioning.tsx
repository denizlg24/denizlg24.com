"use client";

import { useMemo } from "react";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useHistory } from "@/components/security/quant";
import { Empty, Loading } from "@/components/shared";
import { expectedCone } from "@/lib/options-analytics";
import type { OptionContract, OptionsSurface } from "@/lib/options-types";
import { amount, compact, tone } from "@/lib/utils";
import {
  axisTick,
  count,
  expiryLabel,
  Legend,
  money,
  SideTag,
  Stat,
  Tip,
  vol,
} from "./parts";

const dayTick = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const CHART_HEIGHT = 380;
const PLOT_HEIGHT = CHART_HEIGHT - 40;
const LABEL_GAP = 14;
const BACK_DAYS = 130;
const AHEAD_DAYS = 100;

type Level = { name: string; value: number; color: string };

function levelsOf(surface: OptionsSurface): Level[] {
  const { positioning, maxPain, spot } = surface;
  const level = (name: string, value: number | null, color: string) =>
    value == null ? [] : [{ name, value, color }];
  return [
    ...level("Call wall", positioning.callWall, "var(--chart-3)"),
    ...level("Put wall", positioning.putWall, "var(--chart-2)"),
    ...level("Gamma flip", positioning.flip, "var(--chart-4)"),
    ...level("Max pain", maxPain, "var(--muted-foreground)"),
    { name: "Spot", value: spot, color: "var(--foreground)" },
  ];
}

/** Pixel shifts that keep neighbouring labels from printing over each other. */
function spread(levels: Level[], low: number, high: number) {
  const pixel = (value: number) =>
    ((high - value) / (high - low)) * PLOT_HEIGHT;
  let last = Number.NEGATIVE_INFINITY;
  return new Map(
    levels
      .toSorted((a, b) => b.value - a.value)
      .map((level) => {
        const at = Math.max(pixel(level.value), last + LABEL_GAP);
        last = at;
        return [level.name, at - pixel(level.value)];
      }),
  );
}

/** The past price, the range options price ahead of it, and the strikes that matter. */
export function LevelsChart({
  surface,
  title = "Levels",
}: {
  surface: OptionsSurface;
  /** Null where the caller already heads the chart. */
  title?: string | null;
}) {
  const { symbol, spot, spotTime, terms } = surface;
  const prices = useHistory([symbol], 1);
  const levels = levelsOf(surface);
  const rows = useMemo(() => {
    const now = Date.parse(spotTime);
    const past = (prices.data?.series[0]?.points ?? [])
      .map((point) => ({ time: point.time * 1000, close: point.close }))
      .filter(
        (point) =>
          point.time > now - BACK_DAYS * 86_400_000 && point.time < now,
      );
    const cone = expectedCone(
      terms.filter((term) => term.daysToExpiry <= AHEAD_DAYS),
      spot,
      now,
    );
    return [
      ...past.map((point) => ({
        ...point,
        one: null,
        two: null,
        expiry: null,
      })),
      {
        time: now,
        close: spot,
        one: [spot, spot],
        two: [spot, spot],
        expiry: null,
      },
      ...cone.map((point) => ({
        time: Date.parse(point.expiry),
        close: null,
        one: [point.low1, point.high1],
        two: [point.low2, point.high2],
        expiry: point.expiry,
      })),
    ];
  }, [prices.data, terms, spot, spotTime]);
  if (prices.isLoading) return <Loading message="Loading the price history" />;
  const values = [
    ...rows.flatMap((row) => [row.close ?? spot, ...(row.two ?? [])]),
    ...levels.map((level) => level.value),
  ];
  const range = Math.max(...values) - Math.min(...values);
  const step = 10 ** Math.floor(Math.log10(range / 4));
  const low = Math.floor((Math.min(...values) - range * 0.03) / step) * step;
  const high = Math.ceil((Math.max(...values) + range * 0.03) / step) * step;
  const shifts = spread(levels, low, high);
  return (
    <section className="term-block term-stack">
      {title ? <h3>{title}</h3> : null}
      <div style={{ height: CHART_HEIGHT }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            margin={{ top: 10, right: 128, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="time"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={axisTick}
              tickFormatter={(value: number) => dayTick.format(value)}
              minTickGap={50}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              width={52}
              domain={[low, high]}
              allowDataOverflow
              tick={axisTick}
              tickFormatter={(value: number) => value.toFixed(0)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = rows.find((item) => item.time === label);
                if (!active || !row) return null;
                const range = (value: number[] | null) =>
                  value ? `${amount(value[0])} – ${amount(value[1])}` : "—";
                return (
                  <Tip
                    title={
                      row.expiry
                        ? expiryLabel(row.expiry)
                        : dayTick.format(row.time)
                    }
                    rows={
                      row.expiry
                        ? [
                            { name: "68% range", value: range(row.one) },
                            { name: "95% range", value: range(row.two) },
                          ]
                        : [{ name: "Close", value: amount(row.close) }]
                    }
                  />
                );
              }}
            />
            <Area
              dataKey="two"
              stroke="none"
              fill="var(--chart-3)"
              fillOpacity={0.09}
              isAnimationActive={false}
              activeDot={false}
            />
            <Area
              dataKey="one"
              stroke="var(--chart-3)"
              strokeOpacity={0.5}
              fill="var(--chart-3)"
              fillOpacity={0.16}
              isAnimationActive={false}
              activeDot={false}
            />
            {levels.map((level) => (
              <ReferenceLine
                key={level.name}
                y={level.value}
                stroke={level.color}
                strokeWidth={level.name === "Spot" ? 1 : 1.5}
                strokeDasharray={level.name === "Spot" ? "2 3" : "6 3"}
                label={{
                  value: `${level.name} ${amount(level.value)}`,
                  position: "right",
                  dy: shifts.get(level.name) ?? 0,
                  fill: "var(--foreground)",
                  fontSize: 11,
                }}
              />
            ))}
            <Line
              dataKey="close"
              stroke="var(--foreground)"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="term-source">
        The shaded cone is where options price {symbol} to finish at each
        expiry: about 68% of outcomes in the dark band, 95% in the light one.
        Walls are the strikes above and below spot holding the most gamma. Below
        the flip, dealers would sell into falls instead of buying them.
      </p>
    </section>
  );
}

export function GammaProfile({
  surface,
  title = "Dealer gamma by price",
}: {
  surface: OptionsSurface;
  /** Null where the caller already heads the chart. */
  title?: string | null;
}) {
  const { profile, flip } = surface.positioning;
  if (!profile.some((point) => point.gamma))
    return <Empty title="No open interest to profile" />;
  const top = Math.max(...profile.map((point) => point.gamma), 0);
  const bottom = Math.min(...profile.map((point) => point.gamma), 0);
  const split = top === bottom ? 0 : top / (top - bottom);
  return (
    <section className="term-block term-stack">
      {title ? <h3>{title}</h3> : null}
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={profile}
            margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
          >
            <defs>
              <linearGradient id="opt-gamma-fill" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset={split}
                  stopColor="var(--gain)"
                  stopOpacity={0.2}
                />
                <stop
                  offset={split}
                  stopColor="var(--loss)"
                  stopOpacity={0.2}
                />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="price"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={axisTick}
              tickFormatter={(value: number) => value.toFixed(0)}
              minTickGap={36}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={56}
              tick={axisTick}
              tickFormatter={(value: number) => money(value, surface.currency)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = profile.find((point) => point.price === label);
                return active && row ? (
                  <Tip
                    title={`${surface.symbol} at ${amount(row.price)}`}
                    rows={[
                      {
                        name: "Net gamma per 1%",
                        value: money(row.gamma, surface.currency),
                      },
                    ]}
                  />
                ) : null;
              }}
            />
            <Area
              dataKey="gamma"
              stroke="var(--foreground)"
              strokeWidth={2}
              fill="url(#opt-gamma-fill)"
              isAnimationActive={false}
            />
            <ReferenceLine y={0} stroke="var(--strong-border)" />
            <ReferenceLine
              x={surface.spot}
              stroke="var(--foreground)"
              strokeDasharray="2 3"
              label={{
                value: "Spot",
                position: "top",
                fill: "var(--foreground)",
                fontSize: 11,
              }}
            />
            {flip == null ? null : (
              <ReferenceLine
                x={flip}
                stroke="var(--chart-4)"
                strokeDasharray="6 3"
                label={{
                  value: `Flip ${amount(flip)}`,
                  position: "insideBottom",
                  fill: "var(--foreground)",
                  fontSize: 11,
                }}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function GammaByExpiry({ surface }: { surface: OptionsSurface }) {
  const rows = surface.positioning.byExpiry
    .slice(0, 16)
    .map((item) => ({ ...item, label: expiryLabel(item.expiry) }));
  return (
    <section className="term-block term-stack">
      <h3>Dealer gamma by expiry</h3>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={rows}
            margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
            barCategoryGap="22%"
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="label"
              tick={axisTick}
              minTickGap={12}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              orientation="right"
              width={56}
              tick={axisTick}
              tickFormatter={(value: number) => money(value, surface.currency)}
              axisLine={false}
              tickLine={false}
            />
            <ReferenceLine y={0} stroke="var(--strong-border)" />
            <Tooltip
              isAnimationActive={false}
              cursor={{ fill: "var(--muted)" }}
              content={({ active, label }) => {
                const row = rows.find((item) => item.label === label);
                return active && row ? (
                  <Tip
                    title={`${row.label}, ${row.daysToExpiry} days`}
                    rows={[
                      {
                        name: "Per 1% move",
                        value: money(row.gamma, surface.currency),
                      },
                      {
                        name: "Per volatility point",
                        value: money(row.vanna, surface.currency),
                      },
                      {
                        name: "Per day",
                        value: money(row.charm, surface.currency),
                      },
                    ]}
                  />
                ) : null;
              }}
            />
            <Bar
              dataKey="gamma"
              fill="var(--chart-3)"
              radius={2}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function OpenInterestChanges({
  surface,
  open,
}: {
  surface: OptionsSurface;
  open: (item: OptionContract) => void;
}) {
  if (!surface.comparedWith) return null;
  const rows = surface.openInterestChanges.slice(0, 20);
  return (
    <section className="term-block term-stack">
      <h3>Largest changes in open interest</h3>
      {rows.length ? (
        <div className="desk-table-wrap">
          <table className="data-table term-table">
            <thead>
              <tr>
                <th>Contract</th>
                <th>Side</th>
                <th className="num">Change</th>
                <th className="num">Open interest</th>
                <th className="num">Volume</th>
                <th className="num">Last</th>
                <th className="num">IV</th>
                <th className="num">IV change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.contract}>
                  <td>
                    <button
                      type="button"
                      className="security-link"
                      onClick={() => open(item)}
                    >
                      {expiryLabel(item.expiry)} {amount(item.strike)}
                    </button>
                  </td>
                  <td>
                    <SideTag side={item.side} />
                  </td>
                  <td className={`num ${tone(item.openInterestChange)}`}>
                    {(item.openInterestChange ?? 0) > 0 ? "+" : ""}
                    {count(item.openInterestChange)}
                  </td>
                  <td className="num">{count(item.openInterest)}</td>
                  <td className="num">{count(item.volume)}</td>
                  <td className="num">{amount(item.last)}</td>
                  <td className="num">{vol(item.iv)}</td>
                  <td className="num">
                    {item.ivChange == null
                      ? "—"
                      : `${item.ivChange > 0 ? "+" : ""}${(item.ivChange * 100).toFixed(1)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Open interest has not moved" />
      )}
      <p className="term-source">
        Since the session of {expiryLabel(surface.comparedWith)}. A rise means
        new positions were opened, a fall that some were closed; neither says
        who bought and who sold.
      </p>
    </section>
  );
}

export function PositioningView({
  surface,
  open,
}: {
  surface: OptionsSurface;
  open: (item: OptionContract) => void;
}) {
  const { positioning: held, currency, spot } = surface;
  const away = (value: number | null) =>
    value == null
      ? undefined
      : `${value > spot ? "+" : ""}${((value / spot - 1) * 100).toFixed(1)}%`;
  return (
    <div className="term-stack">
      <dl className="quant-stats opt-stats">
        <Stat
          label="Net gamma"
          value={
            <span className={tone(held.gamma)}>
              {money(held.gamma, currency)}
            </span>
          }
          sub="per 1%"
          hint="Shares dealers would trade against a 1% move"
        />
        <Stat
          label="Net vanna"
          value={money(held.vanna, currency)}
          sub="per vol point"
          hint="Change in dealers' share exposure when volatility rises a point"
        />
        <Stat
          label="Net charm"
          value={money(held.charm, currency)}
          sub="per day"
          hint="Change in dealers' share exposure as a day passes"
        />
        <Stat
          label="Gamma flip"
          value={amount(held.flip)}
          sub={away(held.flip)}
        />
        <Stat
          label="Call wall"
          value={amount(held.callWall)}
          sub={away(held.callWall)}
        />
        <Stat
          label="Put wall"
          value={amount(held.putWall)}
          sub={away(held.putWall)}
        />
        <Stat
          label="Max pain"
          value={amount(surface.maxPain)}
          sub={away(surface.maxPain)}
        />
        <Stat
          label="Open contracts"
          value={compact(
            surface.terms.reduce(
              (sum, term) => sum + term.callOpenInterest + term.putOpenInterest,
              0,
            ),
          )}
        />
      </dl>
      <LevelsChart surface={surface} />
      <div className="quant-split opt-split-charts">
        <GammaProfile surface={surface} />
        <GammaByExpiry surface={surface} />
      </div>
      <Legend
        items={[
          { name: "Dealers buy falls and sell rises", color: "var(--gain)" },
          { name: "Dealers add to the move", color: "var(--loss)" },
        ]}
      />
      <p className="term-source">
        Estimates, not reported figures: open interest is priced as if dealers
        were long every call and short every put. Real dealer positions are not
        published.
      </p>
      <OpenInterestChanges surface={surface} open={open} />
    </div>
  );
}
