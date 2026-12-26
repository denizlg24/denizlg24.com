"use client";

import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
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
import { Segment } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import { downloadCsv } from "@/lib/export";
import { gammaExposure, maxPain } from "@/lib/greeks";
import type {
  ExpiryChain,
  OptionsSurface,
  StrikeTotals,
} from "@/lib/options-types";
import { amount, compact, tone } from "@/lib/utils";
import { Choice } from "./chain";
import {
  axisTick,
  CALL,
  ExpiryStrip,
  expiryLabel,
  Legend,
  money,
  PUT,
  Stat,
  Tip,
  vol,
} from "./parts";

const metrics = [
  ["openInterest", "Open interest"],
  ["volume", "Volume"],
  ["gamma", "Gamma exposure (est.)"],
] as const;
type Metric = (typeof metrics)[number][0];
const spans = [
  ["5", "±5%"],
  ["10", "±10%"],
  ["20", "±20%"],
  ["50", "±50%"],
] as const;
type Span = (typeof spans)[number][0];

function totalsOf(chains: ExpiryChain[], spot: number): StrikeTotals[] {
  const rows = new Map<number, StrikeTotals>();
  const contracts = chains.flatMap((chain) => chain.contracts);
  for (const item of contracts) {
    const row = rows.get(item.strike) ?? {
      strike: item.strike,
      callOpenInterest: 0,
      putOpenInterest: 0,
      callVolume: 0,
      putVolume: 0,
      callGamma: 0,
      putGamma: 0,
      callOpenInterestChange: 0,
      putOpenInterestChange: 0,
    };
    if (item.side === "call") {
      row.callOpenInterest += item.openInterest ?? 0;
      row.callVolume += item.volume ?? 0;
      row.callOpenInterestChange += item.openInterestChange ?? 0;
    } else {
      row.putOpenInterest += item.openInterest ?? 0;
      row.putVolume += item.volume ?? 0;
      row.putOpenInterestChange += item.openInterestChange ?? 0;
    }
    rows.set(item.strike, row);
  }
  const exposures = gammaExposure(
    contracts.map((item) => ({
      side: item.side,
      strike: item.strike,
      openInterest: item.openInterest,
      gamma: item.greeks?.gamma ?? null,
    })),
    spot,
  );
  for (const item of exposures) {
    const row = rows.get(item.strike);
    if (row) {
      row.callGamma = item.call;
      row.putGamma = item.put;
    }
  }
  return [...rows.values()].sort((a, b) => a.strike - b.strike);
}

const nearestStrike = (rows: { strike: number }[], value: number | null) =>
  value == null || !rows.length
    ? null
    : rows.reduce((best, row) =>
        Math.abs(row.strike - value) < Math.abs(best.strike - value)
          ? row
          : best,
      ).strike;

export function StrikeView({
  surface,
  chains,
}: {
  surface: OptionsSurface;
  chains: ExpiryChain[];
}) {
  const [scope, setScope] = useState<"all" | "picked">("all");
  const [metric, setMetric] = useState<Metric>("openInterest");
  const [span, setSpan] = useState<Span>("20");
  const { spot, currency } = surface;
  const totals = useMemo(
    () => (scope === "all" ? surface.strikes : totalsOf(chains, spot)),
    [scope, surface, chains, spot],
  );
  const pain = useMemo(
    () =>
      scope === "all"
        ? surface.maxPain
        : maxPain(chains.flatMap((chain) => chain.contracts)),
    [scope, surface, chains],
  );
  const rows = totals
    .filter((row) => Math.abs(row.strike / spot - 1) * 100 <= Number(span))
    .map((row) => ({
      strike: row.strike,
      call:
        metric === "openInterest"
          ? row.callOpenInterest
          : metric === "volume"
            ? row.callVolume
            : row.callGamma,
      put:
        metric === "openInterest"
          ? -row.putOpenInterest
          : metric === "volume"
            ? -row.putVolume
            : row.putGamma,
    }));
  const format = (value: number) =>
    metric === "gamma" ? money(value, currency) : compact(value);
  const netGamma = totals.reduce(
    (sum, row) => sum + row.callGamma + row.putGamma,
    0,
  );
  const spotAt = nearestStrike(rows, spot);
  const painAt =
    pain != null && Math.abs(pain / spot - 1) * 100 <= Number(span)
      ? nearestStrike(rows, pain)
      : null;
  const peak = (pick: (row: StrikeTotals) => number) =>
    totals.reduce<StrikeTotals | null>(
      (best, row) => (pick(row) > (best ? pick(best) : 0) ? row : best),
      null,
    );
  const callWall = peak((row) => row.callOpenInterest);
  const putWall = peak((row) => row.putOpenInterest);
  const picked = chains.map((chain) => expiryLabel(chain.stats.expiry));
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <div className="opt-filters">
          <Segment
            label="Measure"
            value={metric}
            onChange={setMetric}
            options={metrics}
          />
          <Segment
            label="Expiries"
            value={scope}
            onChange={setScope}
            options={[
              ["all", "All expiries"],
              ["picked", picked.length > 1 ? "Selected" : (picked[0] ?? "—")],
            ]}
          />
          <Choice
            label="Strike range"
            value={span}
            options={spans}
            onChange={setSpan}
          />
        </div>
        <button
          type="button"
          className="chip"
          disabled={!totals.length}
          onClick={() => downloadCsv(totals, `${surface.symbol}-strikes`)}
        >
          Export CSV
        </button>
      </div>
      <dl className="quant-stats opt-stats">
        <Stat
          label="Max pain"
          value={amount(pain)}
          hint="Strike where open contracts would pay holders least at expiry"
        />
        <Stat
          label="Most call OI"
          value={amount(callWall?.strike)}
          sub={compact(callWall?.callOpenInterest)}
        />
        <Stat
          label="Most put OI"
          value={amount(putWall?.strike)}
          sub={compact(putWall?.putOpenInterest)}
        />
        <Stat
          label="Net gamma (est.)"
          value={
            <span className={tone(netGamma)}>{money(netGamma, currency)}</span>
          }
          sub="per 1%"
        />
      </dl>
      {!rows.some((row) => row.call || row.put) ? (
        <Empty title="Nothing reported at these strikes" />
      ) : (
        <>
          <div className="quant-chart quant-chart-tall">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={rows}
                stackOffset="sign"
                margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
                barCategoryGap="18%"
              >
                <CartesianGrid vertical={false} stroke="var(--rule)" />
                <XAxis
                  dataKey="strike"
                  tick={axisTick}
                  tickFormatter={(value: number) =>
                    value.toLocaleString("en-US")
                  }
                  minTickGap={28}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  orientation="right"
                  width={56}
                  tick={axisTick}
                  tickFormatter={(value: number) =>
                    format(metric === "gamma" ? value : Math.abs(value))
                  }
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine y={0} stroke="var(--strong-border)" />
                <Tooltip
                  isAnimationActive={false}
                  cursor={{ fill: "var(--muted)" }}
                  content={({ active, label }) => {
                    const row = rows.find((item) => item.strike === label);
                    if (!active || !row) return null;
                    return (
                      <Tip
                        title={`Strike ${amount(row.strike)}`}
                        rows={[
                          {
                            name: "Calls",
                            value: format(row.call),
                            color: CALL,
                          },
                          {
                            name: "Puts",
                            value: format(
                              metric === "gamma" ? row.put : -row.put,
                            ),
                            color: PUT,
                          },
                          ...(metric === "gamma"
                            ? [
                                {
                                  name: "Net",
                                  value: format(row.call + row.put),
                                },
                              ]
                            : []),
                        ]}
                      />
                    );
                  }}
                />
                <Bar
                  dataKey="call"
                  stackId="side"
                  fill={CALL}
                  isAnimationActive={false}
                />
                <Bar
                  dataKey="put"
                  stackId="side"
                  fill={PUT}
                  isAnimationActive={false}
                />
                {spotAt != null ? (
                  <ReferenceLine
                    x={spotAt}
                    stroke="var(--foreground)"
                    label={{
                      value: `Spot ${amount(spot)}`,
                      position: "top",
                      fill: "var(--foreground)",
                      fontSize: 11,
                    }}
                  />
                ) : null}
                {painAt != null ? (
                  <ReferenceLine
                    x={painAt}
                    stroke="var(--muted-foreground)"
                    strokeDasharray="3 3"
                    label={{
                      value: "Max pain",
                      position:
                        pain != null && pain < spot
                          ? "insideBottomRight"
                          : "insideBottomLeft",
                      fill: "var(--muted-foreground)",
                      fontSize: 11,
                    }}
                  />
                ) : null}
              </BarChart>
            </ResponsiveContainer>
          </div>
          <Legend
            items={[
              { name: "Calls, above the line", color: CALL },
              { name: "Puts, below the line", color: PUT },
            ]}
          />
        </>
      )}
      <p className="term-source">
        {metric === "gamma"
          ? "An estimate, not a reported figure: gamma × open interest × 100 × spot² × 1%, assuming dealers are long every call and short every put. Real dealer positions are not published."
          : metric === "openInterest"
            ? "Open interest is counted once a day, after the previous close."
            : "Contracts traded in the latest session."}
        {scope === "all" && surface.terms.length < surface.listed
          ? ` ${surface.terms.length} of ${surface.listed} expiries answered.`
          : ""}
      </p>
    </div>
  );
}

const targets = [7, 30, 90, 180, 365];
const MAX_SMILES = 5;
/** Expiries are ordered, so they take one hue from strong (near) to faint (far). */
const smileColor = (index: number, total: number) =>
  `color-mix(in srgb, var(--chart-3) ${Math.round(100 - (index * 50) / Math.max(1, total - 1))}%, var(--background))`;

export function SmileChart({ surface }: { surface: OptionsSurface }) {
  const usable = surface.terms.filter((term) =>
    surface.smiles.some(
      (smile) => smile.expiry === term.expiry && smile.points.length > 2,
    ),
  );
  const [selected, setSelected] = useState(() => [
    ...new Set(
      targets.flatMap((target) => {
        const best = usable.reduce<(typeof usable)[number] | null>(
          (found, term) =>
            !found ||
            Math.abs(term.daysToExpiry - target) <
              Math.abs(found.daysToExpiry - target)
              ? term
              : found,
          null,
        );
        return best ? [best.expiry] : [];
      }),
    ),
  ]);
  const chosen = usable.filter((term) => selected.includes(term.expiry));
  const rows = useMemo(() => {
    const byStrike = new Map<number, Record<string, number>>();
    for (const smile of surface.smiles) {
      if (!selected.includes(smile.expiry)) continue;
      for (const point of smile.points)
        byStrike.set(point.strike, {
          ...byStrike.get(point.strike),
          strike: point.strike,
          [smile.expiry]: point.iv * 100,
        });
    }
    return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  }, [surface, selected]);
  if (!usable.length)
    return <Empty title="Too few usable quotes to draw a smile" />;
  return (
    <section className="term-block term-stack">
      <h3>Smile</h3>
      <ExpiryStrip
        expiries={usable}
        selected={selected}
        onChange={setSelected}
        max={MAX_SMILES}
      />
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rows}
            margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="strike"
              type="number"
              domain={["dataMin", "dataMax"]}
              tick={axisTick}
              tickFormatter={(value: number) =>
                Math.round(value).toLocaleString("en-US")
              }
              minTickGap={36}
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
            <ReferenceLine
              x={surface.spot}
              stroke="var(--muted-foreground)"
              strokeDasharray="3 3"
              label={{
                value: `Spot ${amount(surface.spot)}`,
                position: "top",
                fill: "var(--muted-foreground)",
                fontSize: 11,
              }}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = rows.find((item) => item.strike === label);
                if (!active || !row) return null;
                return (
                  <Tip
                    title={`Strike ${amount(row.strike)}`}
                    rows={chosen.flatMap((term, index) =>
                      row[term.expiry] == null
                        ? []
                        : [
                            {
                              name: expiryLabel(term.expiry),
                              value: `${row[term.expiry].toFixed(1)}%`,
                              color: smileColor(index, chosen.length),
                            },
                          ],
                    )}
                  />
                );
              }}
            />
            {chosen.map((term, index) => (
              <Line
                key={term.expiry}
                dataKey={term.expiry}
                name={expiryLabel(term.expiry)}
                stroke={smileColor(index, chosen.length)}
                strokeWidth={index === 0 ? 2.2 : 1.8}
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={chosen.map((term, index) => ({
          name: `${expiryLabel(term.expiry)} (${term.daysToExpiry}d)`,
          color: smileColor(index, chosen.length),
        }))}
      />
      <p className="term-source">
        Out-of-the-money contracts: puts below spot, calls above. Nearer
        expiries have the stronger colour.
      </p>
    </section>
  );
}

const dayTicks = [7, 30, 90, 180, 365, 730];

export function TermStructure({ surface }: { surface: OptionsSurface }) {
  const rows = surface.terms.flatMap((term) =>
    term.atmIv == null
      ? []
      : [
          {
            days: term.daysToExpiry,
            expiry: term.expiry,
            atm: term.atmIv * 100,
            put: term.put25DeltaIv == null ? null : term.put25DeltaIv * 100,
            call: term.call25DeltaIv == null ? null : term.call25DeltaIv * 100,
          },
        ],
  );
  const last = rows.at(-1);
  if (rows.length < 2 || !last)
    return <Empty title="Too few expiries for a term structure" />;
  return (
    <section className="term-block term-stack">
      <h3>Term structure</h3>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={rows}
            margin={{ top: 8, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="days"
              type="number"
              scale="sqrt"
              domain={["dataMin", "dataMax"]}
              ticks={dayTicks.filter(
                (day) => day >= rows[0].days && day <= last.days,
              )}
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
              tickFormatter={(value: number) => `${value.toFixed(0)}%`}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = rows.find((item) => item.days === label);
                if (!active || !row) return null;
                return (
                  <Tip
                    title={`${expiryLabel(row.expiry)}, ${row.days} days`}
                    rows={[
                      {
                        name: "At the money",
                        value: vol(row.atm / 100),
                        color: "var(--term-header)",
                      },
                      {
                        name: "25Δ put",
                        value: vol(row.put == null ? null : row.put / 100),
                        color: PUT,
                      },
                      {
                        name: "25Δ call",
                        value: vol(row.call == null ? null : row.call / 100),
                        color: CALL,
                      },
                    ]}
                  />
                );
              }}
            />
            <Line
              dataKey="put"
              stroke={PUT}
              strokeDasharray="4 3"
              strokeWidth={1.2}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
            <Line
              dataKey="call"
              stroke={CALL}
              strokeDasharray="4 3"
              strokeWidth={1.2}
              dot={false}
              connectNulls
              isAnimationActive={false}
            />
            <Line
              dataKey="atm"
              stroke="var(--term-header)"
              strokeWidth={2}
              dot={{ r: 2.5, fill: "var(--term-header)", strokeWidth: 0 }}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <Legend
        items={[
          { name: "At the money", color: "var(--term-header)" },
          { name: "25Δ put", color: PUT, dashed: true },
          { name: "25Δ call", color: CALL, dashed: true },
        ]}
      />
      <p className="term-source">
        One point per listed expiry. The day axis is compressed at long dates.
      </p>
    </section>
  );
}
