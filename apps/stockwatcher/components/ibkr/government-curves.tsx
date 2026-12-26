"use client";

import { useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { dateLabel, Provenance } from "@/components/alt/market";
import { axisTick, Tip } from "@/components/options/parts";
import { Empty, Failure, Loading } from "@/components/shared";
import { yieldChange } from "@/lib/ibkr";
import type { IbkrBond, IbkrBonds } from "@/lib/ibkr-types";
import { tone } from "@/lib/utils";
import { bidAsk, couponText } from "./company-bonds";
import {
  type Feed,
  priceText,
  StateBadge,
  signedBp,
  yieldText,
} from "./shared";
import { tenors, useGovernment } from "./use-bonds";

const countries = [
  { code: "US", name: "United States", color: "var(--chart-3)" },
  { code: "DE", name: "Germany", color: "var(--foreground)", euro: true },
  { code: "FR", name: "France", color: "var(--chart-4)", euro: true },
  { code: "IT", name: "Italy", color: "var(--chart-1)", euro: true },
  {
    code: "ES",
    name: "Spain",
    color: "var(--term-header)",
    dash: "7 3",
    euro: true,
  },
  { code: "GB", name: "United Kingdom", color: "var(--chart-5)" },
  {
    code: "NL",
    name: "Netherlands",
    color: "var(--chart-6)",
    dash: "3 3",
    euro: true,
  },
  {
    code: "PT",
    name: "Portugal",
    color: "var(--muted-foreground)",
    dash: "8 3 2 3",
    euro: true,
  },
] as const satisfies readonly {
  code: string;
  name: string;
  color: string;
  dash?: string;
  euro?: boolean;
}[];
type Country = (typeof countries)[number];
type Code = Country["code"];
type Curve = Country & {
  feed: Feed<IbkrBonds>;
  byTenor: Map<number, IbkrBond>;
  /** Still being put together: no bonds yet, and no failure either. */
  loading: boolean;
};

const isEuro = (country: Country) => "euro" in country;
const dashOf = (country: Country) =>
  "dash" in country ? country.dash : undefined;

/** Every country keeps its own request, so each is drawn as it arrives. */
function useCurves(wanted: (code: Code) => boolean): Curve[] {
  const feeds: Record<Code, Feed<IbkrBonds>> = {
    US: useGovernment("US", wanted("US")),
    DE: useGovernment("DE", wanted("DE")),
    FR: useGovernment("FR", wanted("FR")),
    IT: useGovernment("IT", wanted("IT")),
    ES: useGovernment("ES", wanted("ES")),
    GB: useGovernment("GB", wanted("GB")),
    NL: useGovernment("NL", wanted("NL")),
    PT: useGovernment("PT", wanted("PT")),
  };
  return countries.map((country) => {
    const feed = feeds[country.code];
    const data = feed.data?.data;
    return {
      ...country,
      feed,
      byTenor: new Map(
        data?.bonds.flatMap((bond) =>
          bond.tenor === undefined ? [] : [[bond.tenor, bond] as const],
        ),
      ),
      loading: data ? data.loading === true : !feed.error,
    };
  });
}

export function GovernmentCurves() {
  const [selected, setSelected] = useState<Code[]>(["US", "DE"]);
  const needsGermany = countries.some(
    (country) => isEuro(country) && selected.includes(country.code),
  );
  const curves = useCurves(
    (code) => selected.includes(code) || (code === "DE" && needsGermany),
  );
  const shown = curves.filter((curve) => selected.includes(curve.code));
  const germany = curves.find((curve) => curve.code === "DE");
  const drawn = shown.filter((curve) => curve.byTenor.size > 0);
  const loading = curves.filter(
    (curve) =>
      curve.loading &&
      (selected.includes(curve.code) || (curve.code === "DE" && needsGermany)),
  );
  const euros = drawn.filter((curve) => isEuro(curve) && curve.code !== "DE");
  const open = drawn.some((curve) =>
    [...curve.byTenor.values()].some((bond) => bond.live),
  );
  const [only] = drawn;
  const spread = (curve: Curve, tenor: number) => {
    const own = curve.byTenor.get(tenor)?.yield;
    const base = germany?.byTenor.get(tenor)?.yield;
    return own == null || base == null ? null : (own - base) * 100;
  };
  return (
    <div className="term-stack live">
      <div className="opt-filters" role="group" aria-label="Countries">
        {curves.map((curve) => {
          const active = selected.includes(curve.code);
          return (
            <button
              key={curve.code}
              type="button"
              className="chip"
              aria-pressed={active}
              onClick={() =>
                setSelected(
                  active
                    ? selected.length > 1
                      ? selected.filter((code) => code !== curve.code)
                      : selected
                    : [...selected, curve.code],
                )
              }
            >
              {curve.name}
            </button>
          );
        })}
      </div>
      <div className="live-head">
        {drawn.length ? (
          <StateBadge
            state={
              drawn.some((curve) => curve.feed.broken)
                ? "broken"
                : open
                  ? "live"
                  : "closed"
            }
          />
        ) : null}
        {drawn.length && !open ? (
          <p className="opt-note">Yields are from the last trade or close.</p>
        ) : null}
        {loading.length ? (
          <p className="opt-note" role="status">
            Loading {loading.map((curve) => curve.name).join(", ")}. A first
            load takes up to 15 seconds a country.
          </p>
        ) : null}
      </div>
      {shown.map((curve) =>
        curve.feed.error && !curve.feed.data ? (
          <Failure
            key={curve.code}
            error={new Error(`${curve.name}: ${curve.feed.error.message}`)}
            retry={curve.feed.retry}
          />
        ) : !curve.loading && !curve.feed.error && !curve.byTenor.size ? (
          <Empty key={curve.code} title={`No priced bonds for ${curve.name}`} />
        ) : null,
      )}
      {drawn.length ? (
        <>
          <CurveChart curves={drawn} />
          {drawn.length === 1 && only ? (
            <CountryTable
              curve={only}
              spread={euros.length ? (tenor) => spread(only, tenor) : undefined}
            />
          ) : (
            <>
              <TenorTable
                title="Yield by tenor"
                note={
                  open ? "change since the previous close in basis points" : ""
                }
                curves={drawn}
                cell={(curve, tenor) => {
                  const bond = curve.byTenor.get(tenor);
                  const change = bond ? yieldChange(bond) : null;
                  return (
                    <span title={bond?.name}>
                      {yieldText(bond?.yield)}{" "}
                      {change == null ? null : (
                        <small className={tone(change)}>
                          {signedBp(change)}
                        </small>
                      )}
                    </span>
                  );
                }}
              />
              {euros.length ? (
                <TenorTable
                  title="Spread over Germany"
                  note="basis points, same tenor"
                  curves={euros}
                  cell={(curve, tenor) => signedBp(spread(curve, tenor))}
                />
              ) : null}
            </>
          )}
          <p className="term-source">
            One typical bond per tenor. Yields are to maturity and worked out
            from the price, by each country&apos;s own coupon convention.
          </p>
          {only?.feed.data ? <Provenance result={only.feed.data} /> : null}
        </>
      ) : loading.length ? (
        <Loading message="Loading government bonds" />
      ) : null}
    </div>
  );
}

function CurveChart({ curves }: { curves: Curve[] }) {
  const rows = tenors.map((tenor) => ({
    tenor: `${tenor}Y`,
    ...Object.fromEntries(
      curves.map((curve) => [
        curve.code,
        curve.byTenor.get(tenor)?.yield ?? null,
      ]),
    ),
  }));
  return (
    <div>
      <div className="quant-chart live-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={rows}
            margin={{ top: 12, right: 12, left: 0, bottom: 0 }}
          >
            <CartesianGrid stroke="var(--rule)" vertical={false} />
            <XAxis
              dataKey="tenor"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              width={44}
              tick={axisTick}
              domain={["auto", "auto"]}
              tickFormatter={(value: number) => yieldText(value)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: "var(--strong-border)" }}
              content={({ active, label }) => {
                const tenor = tenors.find((item) => `${item}Y` === label);
                if (!active || tenor === undefined) return null;
                return (
                  <Tip
                    title={`${tenor} years`}
                    rows={curves.map((curve) => ({
                      name: curve.name,
                      value: yieldText(curve.byTenor.get(tenor)?.yield),
                      color: curve.color,
                    }))}
                  />
                );
              }}
            />
            {curves.map((curve) => (
              <Line
                key={curve.code}
                dataKey={curve.code}
                name={curve.name}
                stroke={curve.color}
                strokeWidth={2}
                strokeDasharray={dashOf(curve)}
                dot={{ r: 2.5, strokeDasharray: "none" }}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      {curves.length > 1 ? (
        <ul className="quant-legend opt-legend">
          {curves.map((curve) => (
            <li key={curve.code}>
              <Swatch curve={curve} />
              {curve.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

const Swatch = ({ curve }: { curve: Curve }) => (
  <svg width="18" height="4" aria-hidden>
    <line
      x2="18"
      y1="2"
      y2="2"
      stroke={curve.color}
      strokeWidth="2"
      strokeDasharray={dashOf(curve)}
    />
  </svg>
);

function TenorTable({
  title,
  note,
  curves,
  cell,
}: {
  title: string;
  note: string;
  curves: Curve[];
  cell: (curve: Curve, tenor: number) => React.ReactNode;
}) {
  return (
    <section className="term-block">
      <h3>
        {title} <small className="muted">{note}</small>
      </h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table live-table">
          <thead>
            <tr>
              <th>Country</th>
              {tenors.map((tenor) => (
                <th key={tenor} className="num">
                  {tenor}Y
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {curves.map((curve) => (
              <tr key={curve.code}>
                <th scope="row">{curve.name}</th>
                {tenors.map((tenor) => (
                  <td key={tenor} className="num">
                    {cell(curve, tenor)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function CountryTable({
  curve,
  spread,
}: {
  curve: Curve;
  spread?: (tenor: number) => number | null;
}) {
  return (
    <div className="desk-table-wrap">
      <table className="data-table term-table live-table">
        <thead>
          <tr>
            <th>Tenor</th>
            <th className="num">Yield</th>
            <th className="num">Change bp</th>
            {spread ? <th className="num">Over Germany bp</th> : null}
            <th className="num">Price</th>
            <th className="num">Bid / ask</th>
            <th className="num">Coupon</th>
            <th className="num">Maturity</th>
            <th>Bond</th>
          </tr>
        </thead>
        <tbody>
          {tenors.map((tenor) => {
            const bond = curve.byTenor.get(tenor);
            const change = bond ? yieldChange(bond) : null;
            return (
              <tr key={tenor}>
                <th scope="row">{tenor}Y</th>
                <td className="num">
                  <b>{yieldText(bond?.yield)}</b>
                </td>
                <td className={`num ${tone(change)}`}>{signedBp(change)}</td>
                {spread ? (
                  <td className="num">{signedBp(spread(tenor))}</td>
                ) : null}
                <td className="num">{priceText(bond?.price, 3)}</td>
                <td className="num">{bond ? bidAsk(bond) : "—"}</td>
                <td className="num">{bond ? couponText(bond.coupon) : "—"}</td>
                <td className="num">{dateLabel(bond?.maturity)}</td>
                <td className="muted">{bond?.name ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
