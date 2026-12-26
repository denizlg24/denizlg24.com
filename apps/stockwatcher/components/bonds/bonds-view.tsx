"use client";

import { useMemo, useState } from "react";
import {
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
import {
  dateLabel,
  Gate,
  Provenance,
  Segment,
  useAlt,
} from "@/components/alt/market";
import { CotChart, CotTable } from "@/components/commodities/commodities-view";
import { GovernmentCurves } from "@/components/ibkr/government-curves";
import { useIbkrAccess } from "@/components/options/trades-access";
import { type BoardGroup, QuoteBoard } from "@/components/security/boards";
import { api, Empty, Failure, Loading } from "@/components/shared";
import type {
  Auction,
  AuctionBoard,
  CotBoard,
  ParCurveHistory,
} from "@/lib/alt/rates/types";
import type { AltResult } from "@/lib/alt/types";
import {
  type BondRating,
  sovereignRating,
  usTreasury,
} from "@/lib/bond-ratings";
import { compact, tone } from "@/lib/utils";

const tabs = [
  ["BOARD", "Board"],
  ["CURVE", "Treasury curve"],
  ["CRED", "Credit"],
  ["RATE", "Ratings"],
  ["REAL", "Real yields"],
  ["WORLD", "Policy and global"],
  ["AUCT", "Auctions"],
  ["COT", "Positioning"],
] as const;
/** On the owner's IBKR feeds: listed only with access to them. */
const liveTabs = [...tabs, ["GOVS", "Live curves"]] as const;
type Tab = (typeof liveTabs)[number][0];
const isTab = (value: string | undefined): value is Tab =>
  liveTabs.some(([key]) => key === value);

const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };
const tooltipStyle = {
  background: "var(--card)",
  border: "1px solid var(--strong-border)",
  fontSize: 12,
};
const colors = [
  "var(--term-header)",
  "var(--chart-3)",
  "var(--chart-5)",
  "var(--chart-4)",
  "var(--muted-foreground)",
  "var(--chart-1)",
  "var(--chart-6)",
];
const monthYear = (date: string) =>
  new Intl.DateTimeFormat("en-GB", {
    month: "short",
    year: "2-digit",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
const yieldText = (value: number | null | undefined, digits = 2) =>
  value == null ? "—" : `${value.toFixed(digits)}%`;
const bp = (value: number | null | undefined) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(0)}`;
const share = (value: number | null) =>
  value == null ? "—" : `${(value * 100).toFixed(1)}%`;
const shiftDate = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000)
    .toISOString()
    .slice(0, 10);

const ratesBoard: BoardGroup[] = [
  {
    title: "Treasury yields",
    items: [
      ["^IRX", "13-week bill", "%"],
      ["^FVX", "5-year note", "%"],
      ["^TNX", "10-year note", "%"],
      ["^TYX", "30-year bond", "%"],
      ["^MOVE", "ICE BofA MOVE index", "vol"],
    ],
  },
  {
    title: "Treasury futures",
    items: [
      ["ZT=F", "2-year note", "pts"],
      ["ZF=F", "5-year note", "pts"],
      ["ZN=F", "10-year note", "pts"],
      ["TN=F", "Ultra 10-year", "pts"],
      ["ZB=F", "Bond", "pts"],
      ["UB=F", "Ultra bond", "pts"],
    ],
  },
  {
    title: "Bond funds",
    items: [
      ["SHY", "iShares 1-3 Year Treasury", "USD"],
      ["IEF", "iShares 7-10 Year Treasury", "USD"],
      ["TLT", "iShares 20+ Year Treasury", "USD"],
      ["TIP", "iShares TIPS", "USD"],
      ["AGG", "iShares Core US Aggregate", "USD"],
      ["LQD", "iShares Investment Grade Corporate", "USD"],
      ["HYG", "iShares High Yield Corporate", "USD"],
      ["EMB", "iShares JPM USD Emerging Markets", "USD"],
      ["MUB", "iShares National Muni", "USD"],
      ["BNDX", "Vanguard Total International Bond", "USD"],
    ],
  },
];

const fundSymbols = ratesBoard.flatMap((group) =>
  group.title === "Bond funds" ? group.items.map(([symbol]) => symbol) : [],
);
const sovereignSymbols = ratesBoard.flatMap((group) =>
  group.title === "Bond funds"
    ? []
    : group.items.flatMap(([symbol]) => (symbol === "^MOVE" ? [] : [symbol])),
);

function useBoardRatings() {
  const { data } = useSWR<{ ratings: BondRating[] }>(
    `/api/bonds/ratings?symbols=${fundSymbols.join(",")}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
  return useMemo(
    () =>
      new Map<string, BondRating>([
        ...sovereignSymbols.map(
          (symbol) => [symbol, sovereignRating(symbol)] as const,
        ),
        ...(data?.ratings ?? []).map(
          (rating) => [rating.symbol, rating] as const,
        ),
      ]),
    [data],
  );
}

export function BondsView({
  tab,
  setTab,
  refresh,
  select,
}: {
  tab: string | undefined;
  setTab: (tab: Tab) => void;
  refresh: boolean;
  select: (symbol: string) => void;
}) {
  const ibkr = useIbkrAccess();
  const current: Tab =
    isTab(tab) && (tab !== "GOVS" || ibkr !== "none") ? tab : "BOARD";
  const ratings = useBoardRatings();
  return (
    <div className="term-stack">
      <div className="term-toolbar scroll-tabs">
        <Segment
          label="Bonds section"
          value={current}
          onChange={setTab}
          options={ibkr === "live" ? liveTabs : tabs}
        />
      </div>
      {current === "BOARD" ? (
        <QuoteBoard
          groups={ratesBoard}
          refresh={refresh}
          select={select}
          ratings={ratings}
          source={`Yield indices (CBOE), Treasury futures (CBOT) and bond ETFs via Yahoo Finance; exchange-delayed. Treasury rows carry the issuer's rating (S&P ${usTreasury.agencies[0].rating}, Moody's ${usTreasury.agencies[1].rating}, Fitch ${usTreasury.agencies[2].rating}); fund ratings are the value-weighted average of their holdings' credit buckets, hover for the breakdown.`}
        />
      ) : null}
      {current === "CURVE" ? <ParCurve /> : null}
      {current === "GOVS" ? (
        ibkr === "live" ? (
          <GovernmentCurves />
        ) : (
          <Loading />
        )
      ) : null}
      {current === "CRED" ? (
        <FredPanel
          title="Corporate credit spreads"
          unit="option-adjusted spread over Treasuries, percent"
          series={creditSeries}
        />
      ) : null}
      {current === "RATE" ? (
        <>
          <RatingLadder />
          <FredPanel
            title="Spreads by rating"
            unit="option-adjusted spread over Treasuries, percent"
            series={ratingSpreads}
          />
          <FredPanel
            title="Yields by rating"
            unit="effective yield, percent"
            series={ratingYields}
          />
        </>
      ) : null}
      {current === "REAL" ? (
        <FredPanel
          title="Real yields and inflation expectations"
          unit="percent"
          series={realSeries}
        />
      ) : null}
      {current === "WORLD" ? (
        <>
          <FredPanel
            title="Policy and money-market rates"
            unit="percent"
            series={policySeries}
          />
          <FredPanel
            title="10-year government bond yields"
            unit="percent, monthly averages (OECD)"
            series={globalSeries}
            years={10}
          />
        </>
      ) : null}
      {current === "AUCT" ? <Auctions /> : null}
      {current === "COT" ? <TreasuryPositioning select={select} /> : null}
    </div>
  );
}

/* Treasury par curve */

const lookbacks = [
  { key: "now", label: "Latest", days: 0 },
  { key: "w1", label: "1W ago", days: 7 },
  { key: "m1", label: "1M ago", days: 30 },
  { key: "y1", label: "1Y ago", days: 365 },
  { key: "y2", label: "2Y ago", days: 730 },
] as const;

const curveSpreads = [
  { key: "s2s10", label: "2s10s", short: "2Y", long: "10Y" },
  { key: "s3m10", label: "3m10y", short: "3M", long: "10Y" },
  { key: "s5s30", label: "5s30s", short: "5Y", long: "30Y" },
] as const;

type SpreadKey = (typeof curveSpreads)[number]["key"];
type SpreadRow = { date: string } & Record<SpreadKey, number | null>;

function ParCurve() {
  const state = useAlt<ParCurveHistory>("treasury.curve", { years: 2 }, 0);
  return (
    <Gate state={state}>
      {(result) => {
        const { rows, tenors } = result.data;
        const latest = rows.at(-1);
        if (!latest) return <Empty title="No Treasury curve published" />;
        const at = (days: number) => {
          const cutoff = shiftDate(latest.date, days);
          return rows.findLast((row) => row.date <= cutoff) ?? null;
        };
        const curves = lookbacks.map((look) => ({
          ...look,
          row: at(look.days),
        }));
        const chart = tenors.map((tenor) => ({
          tenor,
          ...Object.fromEntries(
            curves.map((curve) => [
              curve.key,
              curve.row?.yields[tenor] ?? null,
            ]),
          ),
        }));
        const spreads = rows.map(
          (row): SpreadRow => ({
            date: row.date,
            ...(Object.fromEntries(
              curveSpreads.map((spread) => {
                const a = row.yields[spread.short];
                const b = row.yields[spread.long];
                return [
                  spread.key,
                  a == null || b == null ? null : (b - a) * 100,
                ];
              }),
            ) as Record<SpreadKey, number | null>),
          }),
        );
        return (
          <div className="term-stack">
            <div className="quant-split">
              <div>
                <div className="quant-chart">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={chart}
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
                        tickFormatter={(v: number) => `${v.toFixed(1)}%`}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        isAnimationActive={false}
                        contentStyle={tooltipStyle}
                        formatter={(value) =>
                          typeof value === "number" ? yieldText(value) : value
                        }
                      />
                      {curves.map((curve, index) => (
                        <Line
                          key={curve.key}
                          dataKey={curve.key}
                          name={curve.label}
                          stroke={colors[index]}
                          strokeWidth={index === 0 ? 2.2 : 1.1}
                          strokeDasharray={index > 2 ? "4 3" : undefined}
                          dot={{ r: index === 0 ? 3 : 1.5 }}
                          connectNulls
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <ul className="quant-legend">
                  {curves.map((curve, index) => (
                    <li key={curve.key} style={{ color: colors[index] }}>
                      {curve.label}
                      {curve.row ? ` · ${dateLabel(curve.row.date)}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <div className="quant-chart">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={spreads}
                      margin={{ top: 12, right: 0, left: 0, bottom: 0 }}
                    >
                      <CartesianGrid stroke="var(--rule)" vertical={false} />
                      <XAxis
                        dataKey="date"
                        tick={axisTick}
                        minTickGap={50}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={monthYear}
                      />
                      <YAxis
                        orientation="right"
                        width={44}
                        tick={axisTick}
                        tickFormatter={(v: number) => v.toFixed(0)}
                        axisLine={false}
                        tickLine={false}
                      />
                      <ReferenceLine
                        y={0}
                        stroke="var(--loss)"
                        strokeDasharray="3 3"
                      />
                      <Tooltip
                        isAnimationActive={false}
                        contentStyle={tooltipStyle}
                        labelFormatter={(value) => dateLabel(String(value))}
                        formatter={(value) =>
                          typeof value === "number"
                            ? `${value.toFixed(0)} bp`
                            : value
                        }
                      />
                      {curveSpreads.map((spread, index) => (
                        <Line
                          key={spread.key}
                          dataKey={spread.key}
                          name={spread.label}
                          stroke={colors[index]}
                          strokeWidth={index === 0 ? 1.5 : 1.1}
                          dot={false}
                          connectNulls
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <ul className="quant-legend">
                  {curveSpreads.map((spread, index) => {
                    const value = spreads.at(-1)?.[spread.key];
                    return (
                      <li key={spread.key} style={{ color: colors[index] }}>
                        {spread.label}{" "}
                        {typeof value === "number"
                          ? `${value.toFixed(0)} bp`
                          : ""}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
            <div className="desk-table-wrap">
              <table className="data-table term-table">
                <thead>
                  <tr>
                    <th>Tenor</th>
                    <th className="num">Latest</th>
                    <th className="num">1D bp</th>
                    <th className="num">1W bp</th>
                    <th className="num">1M bp</th>
                    <th className="num">1Y bp</th>
                    <th className="num">2Y bp</th>
                  </tr>
                </thead>
                <tbody>
                  {tenors.map((tenor) => {
                    const now = latest.yields[tenor];
                    const previous = rows.at(-2)?.yields[tenor];
                    const change = (row: (typeof curves)[number]["row"]) => {
                      const then = row?.yields[tenor];
                      return now != null && then != null
                        ? (now - then) * 100
                        : null;
                    };
                    const cell = (value: number | null) => (
                      <td className={`num ${tone(value)}`}>{bp(value)}</td>
                    );
                    return (
                      <tr key={tenor}>
                        <th>{tenor}</th>
                        <td className="num">{yieldText(now)}</td>
                        {cell(
                          now != null && previous != null
                            ? (now - previous) * 100
                            : null,
                        )}
                        {curves.slice(1).map((curve) => (
                          <td
                            key={curve.key}
                            className={`num ${tone(change(curve.row))}`}
                          >
                            {bp(change(curve.row))}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Provenance
              result={result}
              detail="par yields on a bond-equivalent basis; spreads in basis points"
            />
          </div>
        );
      }}
    </Gate>
  );
}

/* FRED panels */

type FredSeries = { id: string; label: string };

const creditSeries: FredSeries[] = [
  { id: "BAMLC0A0CM", label: "US investment grade" },
  { id: "BAMLC0A4CBBB", label: "BBB" },
  { id: "BAMLH0A0HYM2", label: "US high yield" },
  { id: "BAMLH0A3HYC", label: "CCC and lower" },
  { id: "BAMLEMCBPIOAS", label: "Emerging-market corporates" },
];
const ratings = [
  { grade: "AAA", oas: "BAMLC0A1CAAA", investment: true },
  { grade: "AA", oas: "BAMLC0A2CAA", investment: true },
  { grade: "A", oas: "BAMLC0A3CA", investment: true },
  { grade: "BBB", oas: "BAMLC0A4CBBB", investment: true },
  { grade: "BB", oas: "BAMLH0A1HYBB", investment: false },
  { grade: "B", oas: "BAMLH0A2HYB", investment: false },
  { grade: "CCC and lower", oas: "BAMLH0A3HYC", investment: false },
] as const;
const ratingSpreads: FredSeries[] = ratings.map((rating) => ({
  id: rating.oas,
  label: rating.grade,
}));
const ratingYields: FredSeries[] = ratings.map((rating) => ({
  id: `${rating.oas}EY`,
  label: rating.grade,
}));
const realSeries: FredSeries[] = [
  { id: "DFII5", label: "5-year TIPS real yield" },
  { id: "DFII10", label: "10-year TIPS real yield" },
  { id: "DFII30", label: "30-year TIPS real yield" },
  { id: "T5YIE", label: "5-year breakeven inflation" },
  { id: "T10YIE", label: "10-year breakeven inflation" },
  { id: "T5YIFR", label: "5y5y forward inflation" },
];
const policySeries: FredSeries[] = [
  { id: "DFF", label: "Effective fed funds" },
  { id: "SOFR", label: "SOFR" },
  { id: "DTB3", label: "3-month bill, discount" },
  { id: "DGS2", label: "2-year Treasury" },
  { id: "MORTGAGE30US", label: "30-year mortgage (Freddie Mac)" },
];
const globalSeries: FredSeries[] = [
  { id: "IRLTLT01USM156N", label: "United States" },
  { id: "IRLTLT01DEM156N", label: "Germany" },
  { id: "IRLTLT01GBM156N", label: "United Kingdom" },
  { id: "IRLTLT01FRM156N", label: "France" },
  { id: "IRLTLT01ITM156N", label: "Italy" },
  { id: "IRLTLT01JPM156N", label: "Japan" },
  { id: "IRLTLT01CAM156N", label: "Canada" },
  { id: "IRLTLT01AUM156N", label: "Australia" },
];

type FredResult = {
  id: string;
  history: { observations: { date: string; value: number }[] } | null;
};

function useFred(series: FredSeries[], from: string) {
  const ids = series.map((item) => item.id);
  return useSWR<FredResult[]>(
    ["fred", ...ids, from],
    async () =>
      Promise.all(
        ids.map(async (id) => ({
          id,
          history: await api<
            AltResult<{ observations: { date: string; value: number }[] }>
          >(
            `/api/alt?${new URLSearchParams({ dataset: "fred.series", id, from })}`,
          )
            .then((result) => result.data)
            .catch(() => null),
        })),
      ),
    { revalidateOnFocus: false, errorRetryCount: 1, keepPreviousData: true },
  );
}

function FredPanel({
  title,
  unit,
  series,
  years = 3,
}: {
  title: string;
  unit: string;
  series: FredSeries[];
  years?: number;
}) {
  const from = useMemo(
    () =>
      new Date(Date.now() - years * 365.25 * 86_400_000)
        .toISOString()
        .slice(0, 10),
    [years],
  );
  const { data, error, isLoading, mutate } = useFred(series, from);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const chart = useMemo(() => {
    const byDate = new Map<string, Record<string, number | string>>();
    for (const item of data ?? [])
      for (const point of item.history?.observations ?? []) {
        const row = byDate.get(point.date) ?? { date: point.date };
        row[item.id] = point.value;
        byDate.set(point.date, row);
      }
    return [...byDate.values()].sort((a, b) =>
      String(a.date).localeCompare(String(b.date)),
    );
  }, [data]);
  if (error) return <Failure error={error} retry={() => void mutate()} />;
  if (isLoading && !data) return <Loading message="Loading FRED series" />;
  const lookup = new Map(data?.map((item) => [item.id, item.history]));
  const change = (id: string, days: number) => {
    const points = lookup.get(id)?.observations ?? [];
    const last = points.at(-1);
    if (!last) return null;
    const cutoff = shiftDate(last.date, days);
    const then = points.findLast((point) => point.date <= cutoff);
    return then ? (last.value - then.value) * 100 : null;
  };
  const failed = series.filter((item) => !lookup.get(item.id));
  return (
    <section className="term-block">
      <h3>
        {title} <small className="muted">{unit}</small>
      </h3>
      <div className="quant-chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={chart}
            margin={{ top: 12, right: 0, left: 0, bottom: 0 }}
          >
            <CartesianGrid stroke="var(--rule)" vertical={false} />
            <XAxis
              dataKey="date"
              tick={axisTick}
              minTickGap={50}
              axisLine={false}
              tickLine={false}
              tickFormatter={monthYear}
            />
            <YAxis
              orientation="right"
              width={44}
              tick={axisTick}
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => v.toFixed(1)}
              axisLine={false}
              tickLine={false}
            />
            <Tooltip
              isAnimationActive={false}
              contentStyle={tooltipStyle}
              labelFormatter={(value) => dateLabel(String(value))}
              formatter={(value, name) =>
                typeof value === "number"
                  ? [
                      yieldText(value),
                      series.find((item) => item.id === name)?.label ?? name,
                    ]
                  : [value, name]
              }
            />
            {series.map((item, index) =>
              hidden.has(item.id) ? null : (
                <Line
                  key={item.id}
                  dataKey={item.id}
                  stroke={colors[index % colors.length]}
                  strokeWidth={index === 0 ? 1.6 : 1.1}
                  strokeDasharray={index >= colors.length ? "4 3" : undefined}
                  dot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              ),
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="desk-table-wrap">
        <table className="data-table term-table">
          <thead>
            <tr>
              <th>Series</th>
              <th className="num">Latest</th>
              <th className="num">As of</th>
              <th className="num">1M bp</th>
              <th className="num">1Y bp</th>
              <th className="num">{years}Y range</th>
            </tr>
          </thead>
          <tbody>
            {series.map((item, index) => {
              const points = lookup.get(item.id)?.observations ?? [];
              const last = points.at(-1);
              const values = points.map((point) => point.value);
              const low = values.length ? Math.min(...values) : null;
              const high = values.length ? Math.max(...values) : null;
              const month = change(item.id, 30);
              const year = change(item.id, 365);
              return (
                <tr key={item.id}>
                  <td>
                    <button
                      type="button"
                      className="security-link"
                      aria-pressed={!hidden.has(item.id)}
                      style={{ color: colors[index % colors.length] }}
                      onClick={() =>
                        setHidden((current) => {
                          const next = new Set(current);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                    >
                      {item.label}
                    </button>{" "}
                    <small className="muted">{item.id}</small>
                  </td>
                  <td className="num">{yieldText(last?.value)}</td>
                  <td className="num muted">
                    {last ? dateLabel(last.date) : "—"}
                  </td>
                  <td className={`num ${tone(month)}`}>{bp(month)}</td>
                  <td className={`num ${tone(year)}`}>{bp(year)}</td>
                  <td className="num muted">
                    {low != null && high != null
                      ? `${low.toFixed(2)}–${high.toFixed(2)}`
                      : "—"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="term-source">
        Federal Reserve Bank of St. Louis (FRED)
        {series.some((item) => item.id.startsWith("BAML"))
          ? "; ICE BofA indices, which FRED limits to recent years"
          : ""}
        {failed.length
          ? ` · not loaded: ${failed.map((item) => item.id).join(", ")}`
          : ""}
        . Click a series to hide it.
      </p>
    </section>
  );
}

function seriesStats(
  history: FredResult["history"] | undefined,
  days: number[],
) {
  const points = history?.observations ?? [];
  const last = points.at(-1);
  if (!last) return null;
  const values = points.map((point) => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const changes = days.map((window) => {
    const cutoff = shiftDate(last.date, window);
    const then = points.findLast((point) => point.date <= cutoff);
    return then ? (last.value - then.value) * 100 : null;
  });
  return {
    last,
    changes,
    rank: high > low ? ((last.value - low) / (high - low)) * 100 : null,
  };
}

function RatingLadder() {
  const from = useMemo(
    () =>
      new Date(Date.now() - 3 * 365.25 * 86_400_000).toISOString().slice(0, 10),
    [],
  );
  const spreads = useFred(ratingSpreads, from);
  const yields = useFred(ratingYields, from);
  if (spreads.error)
    return (
      <Failure error={spreads.error} retry={() => void spreads.mutate()} />
    );
  if (spreads.isLoading && !spreads.data)
    return <Loading message="Loading ratings" />;
  const spreadOf = new Map(
    spreads.data?.map((item) => [item.id, item.history]),
  );
  const yieldOf = new Map(yields.data?.map((item) => [item.id, item.history]));
  const rows = ratings.map((rating, index) => {
    const spread = seriesStats(spreadOf.get(rating.oas), [30, 365]);
    const above = index
      ? spreadOf.get(ratings[index - 1].oas)?.observations.at(-1)?.value
      : undefined;
    const value = spread?.last.value;
    return {
      rating,
      spread,
      yld: seriesStats(yieldOf.get(`${rating.oas}EY`), [30]),
      step: value != null && above != null ? (value - above) * 100 : null,
    };
  });
  return (
    <section className="term-block">
      <h3>
        Corporate bonds by rating{" "}
        <small className="muted">ICE BofA US indices, percent</small>
      </h3>
      <div className="desk-table-wrap">
        <table className="data-table term-table">
          <thead>
            <tr>
              <th>Rating</th>
              <th>Grade</th>
              <th className="num">OAS</th>
              <th className="num">Step bp</th>
              <th className="num">1M bp</th>
              <th className="num">1Y bp</th>
              <th className="num">3Y rank</th>
              <th className="num">Yield</th>
              <th className="num">1M bp</th>
              <th className="num">As of</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ rating, spread, yld, step }) => (
              <tr key={rating.grade}>
                <td>{rating.grade}</td>
                <td className="muted">
                  {rating.investment ? "Investment" : "High yield"}
                </td>
                <td className="num">{yieldText(spread?.last.value)}</td>
                <td className="num muted">{bp(step)}</td>
                <td className={`num ${tone(spread?.changes[0] ?? null)}`}>
                  {bp(spread?.changes[0])}
                </td>
                <td className={`num ${tone(spread?.changes[1] ?? null)}`}>
                  {bp(spread?.changes[1])}
                </td>
                <td className="num muted">
                  {spread?.rank == null ? "—" : spread.rank.toFixed(0)}
                </td>
                <td className="num">{yieldText(yld?.last.value)}</td>
                <td className={`num ${tone(yld?.changes[0] ?? null)}`}>
                  {bp(yld?.changes[0])}
                </td>
                <td className="num muted">
                  {spread ? dateLabel(spread.last.date) : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="term-source">
        Federal Reserve Bank of St. Louis (FRED); ICE BofA US Corporate and High
        Yield indices by composite rating. Step is the extra spread over the
        rating above. 3Y rank places the latest spread between its three-year
        low (0) and high (100).
      </p>
    </section>
  );
}

/* Auctions */

function AuctionTable({
  auctions,
  results,
}: {
  auctions: Auction[];
  results: boolean;
}) {
  return (
    <div className="desk-table-wrap">
      <table className="data-table alt-table">
        <thead>
          <tr>
            <th>Auction</th>
            <th>Security</th>
            <th>CUSIP</th>
            <th className="num">Offering</th>
            {results ? (
              <>
                <th className="num">High yield</th>
                <th className="num">Bid to cover</th>
                <th className="num">Indirect</th>
                <th className="num">Direct</th>
                <th className="num">Dealers</th>
              </>
            ) : (
              <>
                <th>Issue</th>
                <th>Maturity</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {auctions.map((auction) => (
            <tr key={`${auction.cusip}-${auction.auctionDate}`}>
              <td>{dateLabel(auction.auctionDate)}</td>
              <td>
                {auction.term} {auction.type}
                {auction.reopening ? (
                  <small className="muted"> · reopening</small>
                ) : null}
              </td>
              <td className="security-code">{auction.cusip}</td>
              <td className="num">
                {auction.offering == null
                  ? "—"
                  : `$${compact(auction.offering)}`}
              </td>
              {results ? (
                <>
                  <td className="num">
                    {yieldText(auction.highYield, 3)}
                    {auction.type === "FRN" ? (
                      <small className="muted"> DM</small>
                    ) : null}
                  </td>
                  <td className="num">
                    {auction.bidToCover?.toFixed(2) ?? "—"}
                  </td>
                  <td className="num">{share(auction.indirect)}</td>
                  <td className="num">{share(auction.direct)}</td>
                  <td className="num">{share(auction.dealers)}</td>
                </>
              ) : (
                <>
                  <td>{dateLabel(auction.issueDate)}</td>
                  <td>{dateLabel(auction.maturityDate)}</td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Auctions() {
  const state = useAlt<AuctionBoard>("treasury.auctions", {}, 30 * 60_000);
  const [kind, setKind] = useState<"coupons" | "all">("coupons");
  return (
    <Gate state={state}>
      {(result) => {
        const keep = (auction: Auction) =>
          kind === "all" || auction.type !== "Bill";
        const upcoming = result.data.upcoming.filter(keep);
        const done = result.data.results.filter(keep);
        return (
          <div className="term-stack">
            <div className="term-toolbar">
              <Segment
                label="Securities"
                value={kind}
                onChange={setKind}
                options={[
                  ["coupons", "Notes, bonds, TIPS, FRNs"],
                  ["all", "Including bills"],
                ]}
              />
            </div>
            <section className="term-block">
              <h3>Upcoming</h3>
              {upcoming.length ? (
                <AuctionTable auctions={upcoming} results={false} />
              ) : (
                <Empty title="No auctions scheduled" />
              )}
            </section>
            <section className="term-block">
              <h3>Results, last 90 days</h3>
              {done.length ? (
                <AuctionTable auctions={done} results />
              ) : (
                <Empty title="No results in the window" />
              )}
            </section>
            <Provenance
              result={result}
              detail="TIPS clear at a real yield and FRNs at a discount margin (DM); bidder shares are of the competitive amount awarded"
            />
          </div>
        );
      }}
    </Gate>
  );
}

/* CFTC positioning in Treasury futures */

function TreasuryPositioning({ select }: { select: (symbol: string) => void }) {
  const board = useAlt<CotBoard>(
    "cot.board",
    { group: "treasuries" },
    60 * 60_000,
  );
  const [code, setCode] = useState("043602");
  return (
    <Gate state={board}>
      {(result) => {
        const market = result.data.markets.find((m) => m.code === code);
        return (
          <div className="term-stack">
            <CotChart group="treasuries" code={code} symbol={market?.symbol} />
            {market ? (
              <p className="term-source">
                <button
                  type="button"
                  className="security-link"
                  onClick={() => select(market.symbol)}
                >
                  Open {market.symbol}
                </button>
              </p>
            ) : null}
            <CotTable board={result.data} active={code} choose={setCode} />
            <Provenance
              result={result}
              detail="positions as of Tuesday, released Friday; leveraged funds' basis-trade shorts sit opposite asset managers' longs"
            />
          </div>
        );
      }}
    </Gate>
  );
}
