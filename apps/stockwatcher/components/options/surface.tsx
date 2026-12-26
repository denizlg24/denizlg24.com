"use client";

import { useMemo, useState } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Empty } from "@/components/shared";
import {
  defaultExpiry,
  impliedDistribution,
  probabilityBelow,
  type SmilePoint,
} from "@/lib/options-analytics";
import type { OptionsSurface } from "@/lib/options-types";
import { amount } from "@/lib/utils";
import { Choice } from "./chain";
import { axisTick, expiryLabel, Stat, Tip, vol } from "./parts";

const moneyness = [80, 85, 90, 95, 97.5, 100, 102.5, 105, 110, 115, 120];

function ivAt(points: SmilePoint[], strike: number) {
  const upper = points.findIndex((point) => point.strike >= strike);
  if (upper <= 0) return null;
  const a = points[upper - 1];
  const b = points[upper];
  return a.iv + ((b.iv - a.iv) * (strike - a.strike)) / (b.strike - a.strike);
}

/** Volatility by expiry and strike; one hue, darker where options cost more. */
export function VolatilityHeatmap({ surface }: { surface: OptionsSurface }) {
  const rows = surface.terms.flatMap((term) => {
    const smile = surface.smiles.find((item) => item.expiry === term.expiry);
    // The last days before settling price jumps, and would wash out the scale.
    if (!smile || smile.points.length < 3 || term.daysToExpiry < 5) return [];
    return [
      {
        term,
        cells: moneyness.map((level) => ({
          level,
          iv: ivAt(smile.points, (surface.spot * level) / 100),
        })),
      },
    ];
  });
  const values = rows
    .flatMap((row) => row.cells.flatMap((cell) => cell.iv ?? []))
    .sort((a, b) => a - b);
  if (values.length < 4)
    return <Empty title="Too few usable quotes for a surface" />;
  const low = values[Math.floor(values.length * 0.03)];
  const high = values[Math.floor(values.length * 0.97)];
  const strength = (iv: number) =>
    Math.min(1, Math.max(0, (iv - low) / (high - low || 1)));
  return (
    <section className="term-block term-stack">
      <h3>Volatility surface</h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table opt-heat">
          <thead>
            <tr>
              <th>Expiry</th>
              <th className="num">Days</th>
              {moneyness.map((level) => (
                <th key={level} className="num">
                  {level}%<small>{amount((surface.spot * level) / 100)}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ term, cells }) => (
              <tr key={term.expiry}>
                <td>{expiryLabel(term.expiry)}</td>
                <td className="num">{term.daysToExpiry}</td>
                {cells.map(({ level, iv }) => (
                  <td
                    key={level}
                    className="num"
                    style={
                      iv == null
                        ? undefined
                        : {
                            background: `color-mix(in srgb, var(--chart-3) ${Math.round(strength(iv) * 52)}%, transparent)`,
                          }
                    }
                  >
                    {vol(iv)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="term-source">
        Strikes as a share of spot. Out-of-the-money contracts, interpolated
        between listed strikes; expiries under five days out are left off.
      </p>
    </section>
  );
}

/** What one expiry's prices say about where the underlying finishes. */
export function DistributionChart({ surface }: { surface: OptionsSurface }) {
  const usable = surface.terms.filter((term) =>
    surface.smiles.some(
      (smile) => smile.expiry === term.expiry && smile.points.length >= 5,
    ),
  );
  const [expiry, setExpiry] = useState(
    () => defaultExpiry(usable)?.expiry ?? "",
  );
  const [target, setTarget] = useState("");
  const term = usable.find((item) => item.expiry === expiry);
  const points = useMemo(() => {
    const smile = surface.smiles.find((item) => item.expiry === expiry);
    return smile && term
      ? impliedDistribution(smile.points, expiry, {
          spot: surface.spot,
          at: Date.parse(surface.spotTime),
          rate: term.rate,
          dividendYield: surface.dividendYield ?? 0,
        })
      : [];
  }, [surface, expiry, term]);
  if (!term || !points.length)
    return <Empty title="Too few usable quotes for a distribution" />;
  const quantile = (share: number) =>
    points.find((point) => point.below >= share)?.price ?? null;
  const price = Number(target) || surface.spot;
  const below = probabilityBelow(points, price);
  const share = (value: number | null) =>
    value == null ? "—" : `${(value * 100).toFixed(0)}%`;
  return (
    <section className="term-block term-stack">
      <h3>Implied distribution</h3>
      <div className="opt-filters">
        <Choice
          label="Expiry"
          value={expiry}
          options={usable.map(
            (item) =>
              [
                item.expiry,
                `${expiryLabel(item.expiry)} (${item.daysToExpiry}d)`,
              ] as const,
          )}
          onChange={setExpiry}
        />
        <label className="graph-select">
          Price
          <input
            className="studio-select opt-price"
            inputMode="decimal"
            placeholder={surface.spot.toFixed(2)}
            value={target}
            maxLength={10}
            onChange={(event) =>
              setTarget(event.target.value.replace(/[^\d.]/g, ""))
            }
          />
        </label>
      </div>
      <dl className="quant-stats opt-stats">
        <Stat label={`Below ${amount(price)}`} value={share(below)} />
        <Stat
          label={`Above ${amount(price)}`}
          value={share(below == null ? null : 1 - below)}
        />
        <Stat
          label="Middle 80%"
          value={`${amount(quantile(0.1))} – ${amount(quantile(0.9))}`}
        />
        <Stat label="Median" value={amount(quantile(0.5))} />
      </dl>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={points}
            margin={{ top: 18, right: 0, left: 0, bottom: 0 }}
          >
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
            <YAxis hide domain={[0, "auto"]} />
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <Tooltip
              isAnimationActive={false}
              content={({ active, label }) => {
                const row = points.find((point) => point.price === label);
                return active && row ? (
                  <Tip
                    title={`${surface.symbol} at ${amount(row.price)}`}
                    rows={[
                      { name: "Finishes below", value: share(row.below) },
                      { name: "Finishes above", value: share(1 - row.below) },
                    ]}
                  />
                ) : null;
              }}
            />
            <Area
              dataKey="density"
              stroke="var(--chart-3)"
              strokeWidth={2}
              fill="var(--chart-3)"
              fillOpacity={0.14}
              isAnimationActive={false}
            />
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
            {target && price !== surface.spot ? (
              <ReferenceLine x={price} stroke="var(--term-header)" />
            ) : null}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="term-source">
        Read off a curve fitted through the expiry&apos;s smile. These are the
        odds options are priced at, which include what holders pay for
        protection, so they overstate large falls.
      </p>
    </section>
  );
}
