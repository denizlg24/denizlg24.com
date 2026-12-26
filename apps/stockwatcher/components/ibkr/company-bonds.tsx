"use client";

import { useMemo } from "react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { dateLabel, Provenance } from "@/components/alt/market";
import { axisTick, Tip } from "@/components/options/parts";
import {
  Empty,
  Failure,
  Loading,
  SortHead,
  useSort,
} from "@/components/shared";
import { bondIssuer, yieldChange, yieldCurve } from "@/lib/ibkr";
import type { IbkrBond, IbkrBonds } from "@/lib/ibkr-types";
import { tone } from "@/lib/utils";
import { priceText, StateBadge, signedBp, yieldText } from "./shared";
import { useBonds, useGovernment } from "./use-bonds";

type Row = IbkrBond & { spread: number | null };

const COMPANY = "var(--chart-3)";
const TREASURY = "var(--term-header)";
const accessors = {
  name: (bond: Row) => bond.name,
  coupon: (bond: Row) => bond.coupon,
  maturity: (bond: Row) => bond.maturity,
  years: (bond: Row) => bond.years,
  price: (bond: Row) => bond.price,
  yield: (bond: Row) => bond.yield,
  change: (bond: Row) => yieldChange(bond),
  spread: (bond: Row) => bond.spread,
};
const noBonds: IbkrBond[] = [];

/** What a company has borrowed, priced against the Treasury curve. */
export function CompanyBonds({ ticker }: { ticker: string }) {
  const issuer = bondIssuer(ticker);
  const feed = useBonds(issuer ? { issuer, limit: "40" } : null);
  const treasury = useGovernment("US", issuer !== null);
  const bonds = feed.data?.data.bonds ?? noBonds;
  const benchmark = treasury.data?.data.bonds ?? noBonds;
  const curve = useMemo(() => yieldCurve(benchmark), [benchmark]);
  const rows = useMemo(
    () =>
      bonds.map((bond): Row => {
        const base = curve.at(bond.years);
        return {
          ...bond,
          spread:
            bond.yield == null || base == null
              ? null
              : (bond.yield - base) * 100,
        };
      }),
    [bonds, curve],
  );
  const { sorted, sort, toggle } = useSort(rows, accessors, {
    key: "maturity",
    dir: "asc",
  });
  if (!issuer)
    return (
      <Empty title={`No bonds under ${ticker}`}>
        They are listed under the company&apos;s US ticker, such as AAPL.
      </Empty>
    );
  if (!feed.data)
    return feed.error ? (
      <Failure error={feed.error} retry={feed.retry} />
    ) : (
      <Loading message="Loading bonds" />
    );
  const { total } = feed.data.data;
  if (feed.data.data.loading && !rows.length)
    return <Loading message="Loading bonds" />;
  if (!rows.length)
    return <Empty title={`No fixed-rate dollar bonds from ${ticker}`} />;
  const open = [...rows, ...benchmark].some((bond) => bond.live);
  const head = { sort, toggle };
  return (
    <div className="term-stack live">
      <div className="live-head">
        <StateBadge state={feed.broken ? "broken" : open ? "live" : "closed"} />
        <p className="opt-note">
          {open
            ? "Prices in grey are the last trade or close, not a live quote."
            : "Prices and yields are from the last trade or close."}
          {total > rows.length
            ? ` The ${rows.length} of ${total} bonds that mature soonest.`
            : ""}
        </p>
      </div>
      <YieldScatter
        name={ticker}
        rows={rows}
        curve={curve.points}
        loading={!benchmark.length && !treasury.error}
      />
      <div className="term-table-wrap">
        <table className="data-table term-table live-table">
          <thead>
            <tr>
              <SortHead label="Bond" column="name" {...head} />
              <SortHead label="Coupon" column="coupon" {...head} numeric />
              <SortHead label="Maturity" column="maturity" {...head} numeric />
              <SortHead label="Years" column="years" {...head} numeric />
              <SortHead label="Price" column="price" {...head} numeric />
              <SortHead label="Yield" column="yield" {...head} numeric />
              <SortHead label="Change bp" column="change" {...head} numeric />
              <SortHead label="Spread bp" column="spread" {...head} numeric />
              <th className="num">Bid / ask</th>
              <th className="num">ISIN</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((bond) => {
              const change = yieldChange(bond);
              return (
                <tr key={bond.conId} title={bond.error ?? undefined}>
                  <th scope="row">{bond.name}</th>
                  <td className="num">{couponText(bond.coupon)}</td>
                  <td className="num">{dateLabel(bond.maturity)}</td>
                  <td className="num">{bond.years.toFixed(1)}</td>
                  <td className={bond.live ? "num" : "num muted"}>
                    {priceText(bond.price, 3)}
                  </td>
                  <td className={bond.live ? "num" : "num muted"}>
                    {yieldText(bond.yield)}
                  </td>
                  <td className={`num ${tone(change)}`}>{signedBp(change)}</td>
                  <td className="num">{signedBp(bond.spread)}</td>
                  <td className="num">{bidAsk(bond)}</td>
                  <td className="num">{bond.isin ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="term-source">
        Yields are to maturity and worked out from the price, ignoring any right
        to repay early. Spread is the yield less the Treasury curve at the same
        maturity; it is left out beyond the ends of the curve.
      </p>
      <Provenance result={feed.data} detail="USD" />
    </div>
  );
}

export const couponText = (coupon: number) =>
  `${Number(coupon.toFixed(3)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}%`;
export const bidAsk = ({
  bid,
  ask,
}: Pick<IbkrBonds["bonds"][number], "bid" | "ask">) =>
  bid == null && ask == null
    ? "—"
    : `${priceText(bid, 3)} / ${priceText(ask, 3)}`;

function YieldScatter({
  name,
  rows,
  curve,
  loading,
}: {
  name: string;
  rows: Row[];
  curve: { years: number; yield: number }[];
  loading: boolean;
}) {
  const priced = rows.filter((bond) => bond.yield != null);
  if (!priced.length) return null;
  return (
    <div>
      <div className="quant-chart live-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--rule)" />
            <XAxis
              dataKey="years"
              type="number"
              domain={[0, 30]}
              ticks={[0, 5, 10, 15, 20, 25, 30]}
              allowDataOverflow={false}
              tick={axisTick}
              tickFormatter={(value: number) => `${Math.round(value)}y`}
              axisLine={false}
              tickLine={false}
            />
            <YAxis
              dataKey="yield"
              type="number"
              width={44}
              domain={["auto", "auto"]}
              tick={axisTick}
              tickFormatter={(value: number) => yieldText(value)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              cursor={false}
              content={({ active, payload }) => {
                const conId: unknown = payload?.[0]?.payload?.conId;
                const bond = priced.find((item) => item.conId === conId);
                if (!active || !bond) return null;
                return (
                  <Tip
                    title={bond.name}
                    rows={[
                      { name: "Matures", value: dateLabel(bond.maturity) },
                      { name: "Yield", value: yieldText(bond.yield) },
                      {
                        name: "Over Treasuries",
                        value:
                          bond.spread == null
                            ? "—"
                            : `${signedBp(bond.spread)} bp`,
                      },
                    ]}
                  />
                );
              }}
            />
            <Scatter
              name="Treasury curve"
              data={curve}
              line={{ stroke: TREASURY, strokeWidth: 2 }}
              shape={() => <g />}
              legendType="none"
              isAnimationActive={false}
            />
            <Scatter
              name={name}
              data={priced}
              fill={COMPANY}
              stroke="var(--background)"
              isAnimationActive={false}
            />
          </ScatterChart>
        </ResponsiveContainer>
      </div>
      <ul className="quant-legend opt-legend">
        <li>
          <i className="live-dot" aria-hidden />
          {name} bonds
        </li>
        {curve.length ? (
          <li>
            <i aria-hidden style={{ borderTopColor: TREASURY }} />
            Treasury curve
          </li>
        ) : null}
      </ul>
      {!curve.length && loading ? (
        <p className="term-source" role="status">
          Loading the Treasury curve.
        </p>
      ) : null}
    </div>
  );
}
