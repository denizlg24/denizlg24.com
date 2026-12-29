"use client";

import { useState } from "react";
import {
  Area,
  Bar,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ScopeNote, useScope } from "@/components/markets/universe-scope";
import { Empty, SymbolLink } from "@/components/shared";
import type {
  FailsTop,
  ShortSort,
  ShortTicker,
  ShortTop,
} from "@/lib/alt/market/short-types";
import { compact, tone } from "@/lib/utils";
import {
  dateLabel,
  Gate,
  Provenance,
  Segment,
  Stat,
  Tip,
  useAlt,
} from "./market";

const MINUTE = 60_000;
const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };
const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
});
const parse = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`);
const pct = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : `${(value * 100).toFixed(digits)}%`;
const rate = (value: number | null | undefined) =>
  value == null ? "—" : `${value.toFixed(2)}%`;
const usd = (value: number | null | undefined) =>
  value == null ? "—" : `$${compact(value)}`;
const signedPct = (value: number | null | undefined) =>
  value == null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
const lendable = (available: number | null, more: boolean) =>
  available == null
    ? "—"
    : more
      ? `>${compact(available)}`
      : compact(available);

/** General collateral borrows near 0.25–0.5%; double digits marks a hard-to-borrow name. */
const feeTone = (fee: number | null | undefined) =>
  fee != null && fee >= 10 ? "negative" : "";

function InterestChart({ data }: { data: ShortTicker }) {
  const points = data.interest.map((point) => ({
    ...point,
    float:
      data.floatShares && point.shortInterest
        ? point.shortInterest / data.floatShares
        : null,
  }));
  return (
    <div style={{ height: 190 }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={points}
          margin={{ top: 6, right: 0, bottom: 0, left: 0 }}
        >
          <XAxis
            dataKey="settlementDate"
            tickFormatter={(value: string) => shortDate.format(parse(value))}
            tickLine={false}
            axisLine={{ stroke: "var(--strong-border)" }}
            tick={axisTick}
            minTickGap={24}
          />
          <YAxis
            yAxisId="shares"
            width={48}
            tickFormatter={(value: number) => compact(value)}
            tickLine={false}
            axisLine={false}
            tick={axisTick}
          />
          <YAxis
            yAxisId="dtc"
            orientation="right"
            width={32}
            tickLine={false}
            axisLine={false}
            tick={axisTick}
          />
          <Tooltip
            isAnimationActive={false}
            cursor={{ fill: "var(--muted)", opacity: 0.4 }}
            content={({ active, payload }) => {
              const item = payload?.[0]?.payload as
                | (typeof points)[number]
                | undefined;
              if (!active || !item) return null;
              return (
                <Tip>
                  <span>Settled {dateLabel(item.settlementDate)}</span>
                  <strong>{compact(item.shortInterest)} shares short</strong>
                  {item.float != null ? (
                    <span>{pct(item.float)} of float</span>
                  ) : null}
                  <span>
                    {item.daysToCover?.toFixed(2) ?? "—"} days to cover
                  </span>
                </Tip>
              );
            }}
          />
          <Bar
            yAxisId="shares"
            dataKey="shortInterest"
            fill="var(--muted)"
            isAnimationActive={false}
          />
          <Line
            yAxisId="dtc"
            dataKey="daysToCover"
            stroke="var(--foreground)"
            strokeWidth={1.5}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

const stampTime = (stamp: string) =>
  Date.parse(stamp.length === 10 ? `${stamp}T16:00:00Z` : `${stamp}Z`);
const stampLabel = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const stampDay = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function BorrowChart({ data }: { data: ShortTicker }) {
  const points = data.borrowHistory.map((point) => ({
    ...point,
    time: stampTime(point.date),
  }));
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last || points.length < 2) return null;
  const spanDays = (last.time - first.time) / 86_400_000;
  return (
    <>
      <span className="term-source">
        Borrow fee and lendable shares since {stampDay.format(first.time)},
        recorded from each IBKR update
      </span>
      <div style={{ height: 150 }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={points}
            margin={{ top: 6, right: 0, bottom: 0, left: 0 }}
          >
            <XAxis
              dataKey="time"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(value: number) =>
                spanDays < 3
                  ? (stampLabel.format(value).split(", ").at(-1) ?? "")
                  : stampDay.format(value)
              }
              tickLine={false}
              axisLine={{ stroke: "var(--strong-border)" }}
              tick={axisTick}
              minTickGap={24}
            />
            <YAxis yAxisId="available" hide />
            <YAxis
              yAxisId="fee"
              orientation="right"
              width={40}
              tickFormatter={(value: number) =>
                `${value.toFixed(Math.abs(value) < 1 ? 2 : 1)}%`
              }
              tickLine={false}
              axisLine={false}
              tick={axisTick}
            />
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: "var(--strong-border)" }}
              content={({ active, payload }) => {
                const item = payload?.[0]?.payload as
                  | ShortTicker["borrowHistory"][number]
                  | undefined;
                if (!active || !item) return null;
                return (
                  <Tip>
                    <span>
                      {item.date.length === 10
                        ? dateLabel(item.date)
                        : `${stampLabel.format(stampTime(item.date))} ET`}
                    </span>
                    <strong>Fee {rate(item.feeRate)}</strong>
                    <span>{compact(item.available)} lendable</span>
                  </Tip>
                );
              }}
            />
            <Area
              yAxisId="available"
              dataKey="available"
              type="stepAfter"
              fill="var(--muted)"
              stroke="none"
              isAnimationActive={false}
            />
            <Line
              yAxisId="fee"
              dataKey="feeRate"
              type="stepAfter"
              stroke="var(--loss)"
              strokeWidth={1.5}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}

export function ShortInterestView({ ticker }: { ticker: string }) {
  const state = useAlt<ShortTicker>(
    "shorts.ticker",
    { symbol: ticker },
    20 * MINUTE,
  );
  return (
    <Gate state={state}>
      {(result) => {
        const data = result.data;
        const latest = data.latest;
        const volume = data.shortVolume?.latest ?? null;
        const fails = data.fails.slice(-12).toReversed();
        const failTotal = data.fails.reduce(
          (sum, row) => sum + (row.value ?? 0),
          0,
        );
        return (
          <div className="term-stack">
            <section className="term-block">
              <h3>
                Short interest
                {latest ? (
                  <small className="muted">
                    {" "}
                    · settled {dateLabel(latest.settlementDate)}
                  </small>
                ) : null}
              </h3>
              <dl className="term-fields">
                <Stat
                  label="Shares short"
                  value={compact(latest?.shortInterest)}
                />
                <Stat label="% of float" value={pct(data.percentOfFloat)} />
                <Stat
                  label="Days to cover"
                  value={latest?.daysToCover?.toFixed(2) ?? "—"}
                />
                <Stat
                  label="Change"
                  value={
                    <span className={tone(latest?.changePercent)}>
                      {signedPct(latest?.changePercent)}
                    </span>
                  }
                />
                <Stat label="Short value" value={usd(data.shortValue)} />
                <Stat
                  label="Avg daily volume"
                  value={compact(latest?.averageDailyVolume)}
                />
                <Stat label="Float" value={compact(data.floatShares)} />
              </dl>
              {data.interest.length ? (
                <InterestChart data={data} />
              ) : (
                <Empty title="FINRA has no short interest for this symbol" />
              )}
            </section>
            <section className="term-block">
              <h3>
                Cost to borrow
                {data.borrowAsOf ? (
                  <small className="muted">
                    {" "}
                    · IBKR {data.borrowAsOf.replace("T", " ").slice(0, 16)} ET
                  </small>
                ) : null}
              </h3>
              {data.borrow ? (
                <>
                  <dl className="term-fields">
                    <Stat
                      label="Borrow fee"
                      value={
                        <span className={feeTone(data.borrow.feeRate)}>
                          {rate(data.borrow.feeRate)}
                        </span>
                      }
                    />
                    <Stat label="Rebate" value={rate(data.borrow.rebateRate)} />
                    <Stat
                      label="Lendable shares"
                      value={lendable(
                        data.borrow.available,
                        data.borrow.availableMore,
                      )}
                    />
                    <Stat
                      label="Shorts pay per year"
                      value={usd(data.borrowCost?.annual)}
                    />
                    <Stat
                      label="Shorts pay per day"
                      value={usd(data.borrowCost?.daily)}
                    />
                  </dl>
                  <BorrowChart data={data} />
                </>
              ) : (
                <Empty title="IBKR does not list this symbol for lending" />
              )}
            </section>
            <section className="term-block">
              <h3>Settlement and daily short volume</h3>
              <dl className="term-fields">
                <Stat
                  label="Daily short volume"
                  value={compact(volume?.shortVolume)}
                />
                <Stat label="Short share of volume" value={pct(volume?.dpi)} />
                <Stat
                  label="Short share baseline"
                  value={pct(data.shortVolume?.baselineDpi)}
                />
                <Stat
                  label="Fails, last 3 months"
                  value={failTotal ? usd(failTotal) : "—"}
                />
                <Stat
                  label="Reg SHO threshold"
                  value={
                    data.threshold == null
                      ? "—"
                      : data.threshold
                        ? `Listed ${dateLabel(data.thresholdDate)}`
                        : "Not listed"
                  }
                />
              </dl>
              {fails.length ? (
                <div className="desk-table-wrap">
                  <table className="data-table alt-table">
                    <thead>
                      <tr>
                        <th>Settlement date</th>
                        <th className="num">Shares failed</th>
                        <th className="num">Price</th>
                        <th className="num">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fails.map((row) => (
                        <tr key={row.date}>
                          <td>{dateLabel(row.date)}</td>
                          <td className="num">{compact(row.quantity)}</td>
                          <td className="num">
                            {row.price?.toFixed(2) ?? "—"}
                          </td>
                          <td className="num">{usd(row.value)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </section>
            {data.interest.length ? (
              <div className="desk-table-wrap">
                <table className="data-table alt-table">
                  <thead>
                    <tr>
                      <th>Settled</th>
                      <th className="num">Shares short</th>
                      <th className="num">Change</th>
                      <th className="num">% of float</th>
                      <th className="num">Avg daily volume</th>
                      <th className="num">Days to cover</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.interest
                      .slice(-12)
                      .toReversed()
                      .map((point) => (
                        <tr key={point.settlementDate}>
                          <td>{dateLabel(point.settlementDate)}</td>
                          <td className="num">
                            {compact(point.shortInterest)}
                          </td>
                          <td className={`num ${tone(point.changePercent)}`}>
                            {signedPct(point.changePercent)}
                          </td>
                          <td className="num">
                            {data.floatShares
                              ? pct(point.shortInterest / data.floatShares)
                              : "—"}
                          </td>
                          <td className="num">
                            {compact(point.averageDailyVolume)}
                          </td>
                          <td className="num">
                            {point.daysToCover?.toFixed(2) ?? "—"}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            <Provenance
              result={result}
              detail={
                data.missing.length
                  ? `not loaded: ${data.missing.join(", ")}`
                  : "fails under $10k are omitted; float from Yahoo Finance"
              }
            />
          </div>
        );
      }}
    </Gate>
  );
}

const sortOptions = [
  ["daysToCover", "Days to cover"],
  ["shortInterest", "Shares short"],
  ["rising", "Rising"],
  ["falling", "Covering"],
  ["borrowFee", "Borrow fee"],
] as const satisfies readonly (readonly [ShortSort, string])[];

const volumeFloors = [
  ["100000", "100k+"],
  ["500000", "500k+"],
  ["2000000", "2M+"],
] as const;

function ShortLeaders({ select }: { select?: (symbol: string) => void }) {
  const scope = useScope();
  const [sort, setSort] = useState<ShortSort>("daysToCover");
  const [floor, setFloor] =
    useState<(typeof volumeFloors)[number][0]>("500000");
  const state = useAlt<ShortTop>(
    "shorts.top",
    { sort, limit: 200, minVolume: floor },
    30 * MINUTE,
  );
  return (
    <>
      <div className="term-toolbar">
        <Segment
          label="Rank by"
          value={sort}
          onChange={setSort}
          options={sortOptions}
        />
        <Segment
          label="Average daily volume"
          value={floor}
          onChange={setFloor}
          options={volumeFloors}
        />
      </div>
      <Gate state={state}>
        {(result) => {
          const rows = scope.pick(result.data.rows, (row) => row.symbol);
          return (
            <>
              {rows.length ? (
                <div className="desk-table-wrap">
                  <table className="data-table alt-table">
                    <thead>
                      <tr>
                        <th>Symbol</th>
                        <th>Name</th>
                        <th className="num">Shares short</th>
                        <th className="num">Change</th>
                        <th className="num">Days to cover</th>
                        <th className="num">Borrow fee</th>
                        <th className="num">Lendable</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr key={row.symbol}>
                          <td>
                            {select ? (
                              <SymbolLink symbol={row.symbol} select={select} />
                            ) : (
                              row.symbol
                            )}
                          </td>
                          <td className="muted">{row.name}</td>
                          <td className="num">{compact(row.shortInterest)}</td>
                          <td className={`num ${tone(row.changePercent)}`}>
                            {signedPct(row.changePercent)}
                          </td>
                          <td className="num">
                            {row.daysToCover?.toFixed(2) ?? "—"}
                          </td>
                          <td className={`num ${feeTone(row.feeRate)}`}>
                            {rate(row.feeRate)}
                          </td>
                          <td className="num">
                            {lendable(row.available, row.availableMore)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <Empty title="No symbols above the volume floor" />
              )}
              <ScopeNote shown={rows.length} total={result.data.rows.length} />
              <Provenance
                result={result}
                detail={`settled ${dateLabel(result.data.settlementDate)}${result.data.borrowAsOf ? ` · borrow ${result.data.borrowAsOf.replace("T", " ").slice(0, 16)} ET` : ""}`}
              />
            </>
          );
        }}
      </Gate>
    </>
  );
}

function FailLeaders({ select }: { select?: (symbol: string) => void }) {
  const scope = useScope();
  const state = useAlt<FailsTop>("shorts.fails", { limit: 200 }, 60 * MINUTE);
  return (
    <Gate state={state}>
      {(result) => {
        const rows = scope.pick(result.data.rows, (row) => row.symbol);
        return (
          <>
            <div className="desk-table-wrap">
              <table className="data-table alt-table">
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Description</th>
                    <th>Last fail</th>
                    <th className="num">Shares</th>
                    <th className="num">Price</th>
                    <th className="num">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.symbol}>
                      <td>
                        {select ? (
                          <SymbolLink symbol={row.symbol} select={select} />
                        ) : (
                          row.symbol
                        )}
                      </td>
                      <td className="muted">{row.description}</td>
                      <td>{dateLabel(row.date)}</td>
                      <td className="num">{compact(row.quantity)}</td>
                      <td className="num">{row.price?.toFixed(2) ?? "—"}</td>
                      <td className="num">{usd(row.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ScopeNote shown={rows.length} total={result.data.rows.length} />
            <Provenance
              result={result}
              detail="largest outstanding fail per symbol on its latest day in the file"
            />
          </>
        );
      }}
    </Gate>
  );
}

export function ShortInterestBoard({
  select,
}: {
  select?: (symbol: string) => void;
}) {
  const [tab, setTab] = useState<"interest" | "fails">("interest");
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <Segment
          label="Dataset"
          value={tab}
          onChange={setTab}
          options={[
            ["interest", "Short interest and borrow"],
            ["fails", "Fails to deliver"],
          ]}
        />
      </div>
      {tab === "interest" ? (
        <ShortLeaders select={select} />
      ) : (
        <FailLeaders select={select} />
      )}
    </div>
  );
}
