"use client";

import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Segment } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import {
  buildStrategy,
  horizonOf,
  type Leg,
  legFrom,
  type OptionLeg,
  profitAt,
  type StrategyKey,
  strategies,
  summarise,
} from "@/lib/option-strategy";
import { yearsToExpiry } from "@/lib/options-analytics";
import type {
  ExpiryStats,
  OptionContract,
  OptionsChainResponse,
} from "@/lib/options-types";
import { amount, tone } from "@/lib/utils";
import { Choice } from "./chain";
import {
  axisTick,
  expiryLabel,
  Legend,
  Stat,
  Tip,
  useChain,
  vol,
} from "./parts";

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const POINTS = 160;
const spans = [
  ["1", "±1σ"],
  ["2", "±2σ"],
  ["3", "±3σ"],
] as const;
type Span = (typeof spans)[number][0];

const whole = (value: number | null, currency: string | null) =>
  value == null
    ? "Unlimited"
    : `${value <= -0.5 ? "−" : ""}${currency === "USD" ? "$" : ""}${Math.abs(value).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

/** Added legs of the same contract net against each other. */
export function mergeLeg(legs: Leg[], leg: Leg): Leg[] {
  const same = (item: Leg) =>
    item.kind === leg.kind &&
    (item.kind === "stock" ||
      leg.kind === "stock" ||
      (item.strike === leg.strike && item.expiry === leg.expiry));
  const held = legs.find(same);
  if (!held) return [...legs, leg];
  return legs
    .map((item) =>
      item === held
        ? { ...item, quantity: item.quantity + leg.quantity }
        : item,
    )
    .filter((item) => item.quantity !== 0);
}

export function StrategyView({
  data,
  terms,
  legs,
  setLegs,
}: {
  data: OptionsChainResponse;
  terms: ExpiryStats[] | undefined;
  /** Null until a strategy is picked or a contract added. */
  legs: Leg[] | null;
  setLegs: (legs: Leg[]) => void;
}) {
  const [preset, setPreset] = useState<StrategyKey>("bull-call");
  const [elapsed, setElapsed] = useState(0);
  const [shift, setShift] = useState(0);
  const [span, setSpan] = useState<Span>("2");
  const { spot, currency } = data;
  const base = data.chains[0];
  const later = data.expiries.find(
    (item) => base && item.daysToExpiry >= base.stats.daysToExpiry + 21,
  );
  const needed = [
    ...new Set([
      ...(base ? [base.stats.expiry] : []),
      ...(later ? [later.expiry] : []),
      ...(legs ?? []).flatMap((leg) =>
        leg.kind === "stock" ? [] : [leg.expiry],
      ),
    ]),
  ].slice(0, 6);
  const chains = useChain(data.symbol, needed);
  const loaded = new Map(
    [...data.chains, ...(chains.data?.chains ?? [])].map((chain) => [
      chain.stats.expiry,
      chain,
    ]),
  );
  const front = base ? (loaded.get(base.stats.expiry)?.contracts ?? []) : [];
  const back = later ? (loaded.get(later.expiry)?.contracts ?? []) : [];
  const built = useMemo(
    () => legs ?? buildStrategy(preset, spot, front, back) ?? [],
    [legs, preset, spot, front, back],
  );

  const at = Date.parse(data.spotTime);
  const inputs = {
    spot,
    at,
    rate: base?.stats.rate ?? 0.04,
    dividendYield: data.dividendYield ?? 0,
  };
  const horizon = horizonOf(built);
  const horizonTerm = terms?.find((term) => term.expiry === horizon);
  const odds =
    horizonTerm?.atmIv ??
    (horizon ? loaded.get(horizon)?.stats.atmIv : null) ??
    null;
  const summary = built.length ? summarise(built, inputs, odds) : null;
  const end = horizon ? Date.parse(`${horizon}T21:00:00Z`) : at;
  const days = Math.max(0, Math.round((end - at) / 86_400_000));
  const day = Math.min(elapsed, days);
  const when = day >= days ? end : at + day * 86_400_000;
  const width =
    (odds ?? 0.3) * Math.sqrt(horizon ? yearsToExpiry(horizon, at) : 0.1);
  const strikes = built.flatMap((leg) =>
    leg.kind === "stock" ? [] : [leg.strike],
  );
  const low = Math.max(
    0.01,
    Math.min(
      spot * Math.exp(-Number(span) * width),
      ...strikes.map((k) => k * 0.97),
    ),
  );
  const high = Math.max(
    spot * Math.exp(Number(span) * width),
    ...strikes.map((k) => k * 1.03),
  );
  const rows = Array.from({ length: POINTS + 1 }, (_, index) => {
    const price = low + ((high - low) * index) / POINTS;
    return {
      price,
      expiry: profitAt(built, price, end, inputs),
      planned: profitAt(built, price, when, inputs, shift / 100),
    };
  });
  const top = Math.max(...rows.map((row) => row.expiry), 0);
  const bottom = Math.min(...rows.map((row) => row.expiry), 0);
  const split = top === bottom ? 0 : top / (top - bottom);

  const change = (index: number, next: Leg | null) =>
    setLegs(
      built.flatMap((leg, position) =>
        position === index ? (next ? [next] : []) : [leg],
      ),
    );
  const contractsOf = (leg: OptionLeg) =>
    (loaded.get(leg.expiry)?.contracts ?? []).filter(
      (item) => item.side === leg.kind,
    );
  const reprice = (leg: OptionLeg, item: OptionContract | undefined) =>
    item ? legFrom(item, leg.quantity) : null;

  const steps = [0, 0.25, 0.5, 0.75, 1].map((share) =>
    Math.round(days * share),
  );
  const columns = [...new Set(steps)];
  const grid = Array.from(
    { length: 9 },
    (_, index) =>
      spot * Math.exp((1 - index / 4) * Math.min(Number(span), 2) * width),
  );
  const cells = grid.map((price) =>
    columns.map((step) =>
      profitAt(
        built,
        price,
        step >= days ? end : at + step * 86_400_000,
        inputs,
        step >= days ? 0 : shift / 100,
      ),
    ),
  );
  const largest = Math.max(1, ...cells.flat().map(Math.abs));

  return (
    <div className="term-stack">
      <div className="opt-presets" role="group" aria-label="Strategy">
        {strategies.map((item) => (
          <button
            key={item.key}
            type="button"
            className="chip"
            aria-pressed={!legs && preset === item.key}
            title={item.view}
            onClick={() => {
              setPreset(item.key);
              const next = buildStrategy(item.key, spot, front, back);
              if (next) setLegs(next);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {!built.length || !summary ? (
        <Empty title="No priced contracts for this strategy">
          Pick another expiry, or add contracts from the chain.
        </Empty>
      ) : (
        <>
          <div className="desk-table-wrap">
            <table className="data-table term-table opt-legs">
              <thead>
                <tr>
                  <th>Leg</th>
                  <th className="num">Contracts</th>
                  <th>Strike</th>
                  <th>Expiry</th>
                  <th className="num">Price</th>
                  <th className="num">IV</th>
                  <th className="num">Cost</th>
                  <th aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {built.map((leg, index) => (
                  <tr
                    key={
                      leg.kind === "stock"
                        ? "stock"
                        : `${leg.kind}${leg.strike}${leg.expiry}`
                    }
                  >
                    <td>
                      {leg.quantity > 0 ? "Buy" : "Sell"}{" "}
                      {leg.kind === "stock" ? "100 shares" : leg.kind}
                    </td>
                    <td className="num">
                      <span className="opt-stepper">
                        <button
                          type="button"
                          aria-label="One fewer"
                          onClick={() =>
                            change(index, {
                              ...leg,
                              quantity:
                                leg.quantity === 1 ? -1 : leg.quantity - 1,
                            })
                          }
                        >
                          −
                        </button>
                        {leg.quantity}
                        <button
                          type="button"
                          aria-label="One more"
                          onClick={() =>
                            change(index, {
                              ...leg,
                              quantity:
                                leg.quantity === -1 ? 1 : leg.quantity + 1,
                            })
                          }
                        >
                          +
                        </button>
                      </span>
                    </td>
                    {leg.kind === "stock" ? (
                      <>
                        <td>—</td>
                        <td>—</td>
                      </>
                    ) : (
                      <>
                        <td>
                          <Choice
                            label="Strike"
                            value={String(leg.strike)}
                            options={contractsOf(leg)
                              .filter(
                                (item) =>
                                  item.strike === leg.strike ||
                                  legFrom(item, 1) !== null,
                              )
                              .map(
                                (item) =>
                                  [
                                    String(item.strike),
                                    amount(item.strike),
                                  ] as const,
                              )}
                            onChange={(strike) => {
                              const next = reprice(
                                leg,
                                contractsOf(leg).find(
                                  (item) => String(item.strike) === strike,
                                ),
                              );
                              if (next) change(index, next);
                            }}
                          />
                        </td>
                        <td>{expiryLabel(leg.expiry)}</td>
                      </>
                    )}
                    <td className="num">{amount(leg.price)}</td>
                    <td className="num">
                      {leg.kind === "stock" ? "—" : vol(leg.iv)}
                    </td>
                    <td className="num">
                      {whole(leg.quantity * leg.price * 100, currency)}
                    </td>
                    <td className="num">
                      <button
                        type="button"
                        className="opt-copy"
                        aria-label="Remove leg"
                        onClick={() => change(index, null)}
                      >
                        <X size={13} aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="opt-filters">
            <button
              type="button"
              className="chip"
              onClick={() =>
                setLegs(
                  mergeLeg(built, { kind: "stock", quantity: 1, price: spot }),
                )
              }
            >
              <Plus size={12} aria-hidden /> 100 shares
            </button>
            <span className="muted">
              Click any contract in the chain to add it here.
            </span>
          </div>
          <dl className="quant-stats opt-stats">
            <Stat
              label={summary.cost >= 0 ? "Cost" : "Credit"}
              value={whole(Math.abs(summary.cost), currency)}
            />
            <Stat
              label="Most it can make"
              value={whole(summary.maxProfit, currency)}
            />
            <Stat
              label="Most it can lose"
              value={whole(summary.maxLoss, currency)}
            />
            <Stat
              label="Breakeven"
              value={summary.breakevens.map(amount).join(" · ") || "—"}
            />
            <Stat
              label="Chance of profit"
              value={
                summary.probabilityOfProfit == null
                  ? "—"
                  : `${(summary.probabilityOfProfit * 100).toFixed(0)}%`
              }
              hint="If returns are lognormal at the expiry's at-the-money volatility"
            />
            <Stat
              label="Delta"
              value={summary.greeks.delta.toFixed(0)}
              sub="shares"
              hint="Moves like this many shares"
            />
            <Stat
              label="Theta"
              value={whole(summary.greeks.theta, currency)}
              sub="a day"
            />
            <Stat
              label="Vega"
              value={whole(summary.greeks.vega, currency)}
              sub="a vol point"
            />
          </dl>
          <div className="opt-filters">
            <label className="opt-slider">
              <span>
                {day >= days
                  ? "At expiry"
                  : day === 0
                    ? "Today"
                    : `In ${day} days`}
                , {dayFormat.format(when)}
              </span>
              <input
                type="range"
                min={0}
                max={days}
                value={day}
                onChange={(event) => setElapsed(Number(event.target.value))}
              />
            </label>
            <label className="opt-slider">
              <span>
                Volatility {shift > 0 ? "+" : ""}
                {shift} pts
              </span>
              <input
                type="range"
                min={-20}
                max={30}
                value={shift}
                onChange={(event) => setShift(Number(event.target.value))}
              />
            </label>
            <Segment
              label="Price range"
              value={span}
              onChange={setSpan}
              options={spans}
            />
          </div>
          <div className="quant-chart quant-chart-tall">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={rows}
                margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="opt-payoff" x1="0" y1="0" x2="0" y2="1">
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
                  domain={[low, high]}
                  tick={axisTick}
                  tickFormatter={(value: number) => value.toFixed(0)}
                  minTickGap={36}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  orientation="right"
                  width={64}
                  tick={axisTick}
                  tickFormatter={(value: number) => whole(value, currency)}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceArea
                  x1={Math.max(low, spot * Math.exp(-width))}
                  x2={Math.min(high, spot * Math.exp(width))}
                  fill="var(--muted)"
                  fillOpacity={0.7}
                />
                <Tooltip
                  isAnimationActive={false}
                  content={({ active, label }) => {
                    const row = rows.find((item) => item.price === label);
                    return active && row ? (
                      <Tip
                        title={`${data.symbol} at ${amount(row.price)} (${((row.price / spot - 1) * 100).toFixed(1)}%)`}
                        rows={[
                          {
                            name: dayFormat.format(when),
                            value: whole(row.planned, currency),
                            color: "var(--term-header)",
                          },
                          {
                            name: "At expiry",
                            value: whole(row.expiry, currency),
                            color: "var(--foreground)",
                          },
                        ]}
                      />
                    ) : null;
                  }}
                />
                <Area
                  dataKey="expiry"
                  stroke="var(--foreground)"
                  strokeWidth={2}
                  fill="url(#opt-payoff)"
                  isAnimationActive={false}
                />
                <Line
                  dataKey="planned"
                  stroke="var(--term-header)"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
                <ReferenceLine y={0} stroke="var(--strong-border)" />
                <ReferenceLine
                  x={spot}
                  stroke="var(--foreground)"
                  strokeDasharray="2 3"
                  label={{
                    value: `Spot ${amount(spot)}`,
                    position: "top",
                    fill: "var(--foreground)",
                    fontSize: 11,
                  }}
                />
                {summary.breakevens
                  .filter((price) => price > low && price < high)
                  .map((price) => (
                    <ReferenceLine
                      key={price}
                      x={price}
                      stroke="var(--muted-foreground)"
                      strokeDasharray="6 3"
                      label={{
                        value: amount(price),
                        position: "insideBottomLeft",
                        fill: "var(--muted-foreground)",
                        fontSize: 11,
                      }}
                    />
                  ))}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          <Legend
            items={[
              { name: "At expiry", color: "var(--foreground)" },
              { name: dayFormat.format(when), color: "var(--term-header)" },
            ]}
          />
          <div className="desk-table-wrap">
            <table className="data-table term-table opt-heat">
              <thead>
                <tr>
                  <th className="num">{data.symbol}</th>
                  {columns.map((step) => (
                    <th key={step} className="num">
                      {step >= days
                        ? "At expiry"
                        : step === 0
                          ? "Today"
                          : dayFormat.format(at + step * 86_400_000)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.map((price, index) => (
                  <tr key={price}>
                    <th scope="row" className="num">
                      {amount(price)}{" "}
                      <small className="muted">
                        {((price / spot - 1) * 100).toFixed(1)}%
                      </small>
                    </th>
                    {cells[index].map((value, column) => (
                      <td
                        key={columns[column]}
                        className={`num ${tone(value)}`}
                        style={{
                          background: `color-mix(in srgb, var(${value >= 0 ? "--gain" : "--loss"}) ${Math.round((Math.abs(value) / largest) * 24)}%, transparent)`,
                        }}
                      >
                        {value > 0 ? "+" : ""}
                        {whole(value, currency)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="term-source">
            Profit for the whole position, priced at the midpoint or last trade
            before commissions. The grey band is the one standard deviation
            range. Values before expiry are Black-Scholes and ignore early
            exercise.
          </p>
        </>
      )}
    </div>
  );
}
