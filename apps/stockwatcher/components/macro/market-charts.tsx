"use client";

import { useState } from "react";
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import type { MarginRow, Revisions } from "@/lib/alt/macro/types";
import {
  type HistoryRange,
  historyRanges,
  marginView,
  revisionsBySector,
  within,
} from "@/lib/macro";
import { compact, tone } from "@/lib/utils";
import {
  Figure,
  joinSeries,
  Legend,
  MacroChart,
  monthLabel,
  Outside,
  palette,
  Section,
  signed,
  signedPercent,
} from "./chart";
import { SurprisesView, useMacroBoard } from "./economics";

const HOUR = 3_600_000;
const ranges = historyRanges.map((range) => [range, range] as const);

const fromYear = (last: string, range: HistoryRange) =>
  range === "Max"
    ? ""
    : `${Number(last.slice(0, 4)) - Number(range.slice(0, -1))}${last.slice(4)}`;

function Margin() {
  const state = useAlt<MarginRow[]>("market.margin", {}, HOUR);
  const board = useMacroBoard();
  const [view, setView] = useState<"level" | "growth" | "ratio">("growth");
  const [range, setRange] = useState<HistoryRange>("10Y");
  return (
    <Section
      title="Margin debt and the S&P 500"
      subtitle="What investors borrow against their shares, monthly"
      actions={
        <>
          <Segment
            label="View"
            value={view}
            onChange={setView}
            options={[
              ["growth", "Change on year"],
              ["level", "Level"],
              ["ratio", "Debt to cash"],
            ]}
          />
          <Segment
            label="Range"
            value={range}
            onChange={setRange}
            options={ranges}
          />
        </>
      }
    >
      <Gate state={state}>
        {(result) => {
          const rows = marginView(result.data);
          const last = rows[rows.length - 1];
          const shown = rows.filter(
            (row) => row.date >= fromYear(last.date, range),
          );
          const second =
            view === "growth"
              ? {
                  key: "stocksGrowth",
                  axis: "right" as const,
                  format: (value: number) => signedPercent(value, 0),
                }
              : {
                  key: "stocks",
                  axis: "right" as const,
                  format: (value: number) => compact(value),
                };
          const first =
            view === "growth"
              ? {
                  key: "debtGrowth",
                  name: "Margin debt",
                  axis: "right" as const,
                  format: (value: number) => signedPercent(value, 0),
                }
              : view === "level"
                ? {
                    key: "debt",
                    name: "Margin debt",
                    axis: "left" as const,
                    format: (value: number) => `$${compact(value * 1e9)}`,
                  }
                : {
                    key: "leverage",
                    name: "Debt to free credit",
                    axis: "left" as const,
                    format: (value: number) => `${value.toFixed(1)}×`,
                  };
          const series = [
            { ...first, color: "var(--chart-1)" },
            { ...second, name: "S&P 500", color: "var(--chart-2)" },
          ];
          return (
            <>
              <div className="stat-row">
                <Figure
                  lead
                  label={monthLabel(last.date)}
                  value={`$${compact(last.debt * 1e9)}`}
                  sub={`${signedPercent(last.debtGrowth)} on the year`}
                />
                <Figure
                  label="S&P 500 on the year"
                  value={signedPercent(last.stocksGrowth)}
                  tone={tone(last.stocksGrowth)}
                />
                <Figure
                  label="Debt growing faster by"
                  value={
                    last.debtGrowth === null || last.stocksGrowth === null
                      ? "—"
                      : `${signed(last.debtGrowth - last.stocksGrowth)} pp`
                  }
                />
                <Figure
                  label="Debt to free credit"
                  value={
                    last.leverage === null
                      ? "—"
                      : `${last.leverage.toFixed(2)}×`
                  }
                />
              </div>
              <MacroChart
                label="Margin debt and the S&P 500"
                rows={shown}
                period="month"
                recessions={board.data?.data.recessions}
                levels={view === "growth" ? [{ value: 0 }] : []}
                series={series}
              />
              <Legend series={series} />
              <Provenance
                result={result}
                detail={
                  <>
                    free credit is cash clients could withdraw ·{" "}
                    <Outside href="https://en.macromicro.me/collections/34/us-stock-relative/89294/sp500-finra">
                      MacroMicro
                    </Outside>
                  </>
                }
              />
            </>
          );
        }}
      </Gate>
    </Section>
  );
}

const shortNames: Record<string, string> = {
  delinquency: "All loans",
  "delinquency-cards": "Credit cards",
  "delinquency-consumer": "Consumer",
  "delinquency-mortgages": "Mortgages",
  "delinquency-offices": "Commercial property",
  "delinquency-business": "Business",
  "chargeoffs-cards": "Card losses",
};

function Delinquency() {
  const state = useMacroBoard();
  const [range, setRange] = useState<HistoryRange>("Max");
  const [hidden, setHidden] = useState<string[]>([
    "delinquency-consumer",
    "chargeoffs-cards",
  ]);
  return (
    <Section
      title="Overdue loans"
      subtitle="Share of US bank loans 30 days or more late, quarterly"
      actions={
        <Segment
          label="Range"
          value={range}
          onChange={setRange}
          options={ranges}
        />
      }
    >
      <Gate state={state}>
        {(result) => {
          const all = result.data.series
            .filter((row) => row.group === "Credit")
            .map((row, i) => ({ row, color: palette[i % palette.length] }));
          const shown = all.filter(({ row }) => !hidden.includes(row.key));
          return (
            <>
              <div className="macro-toggles">
                {all.map(({ row, color }) => {
                  const off = hidden.includes(row.key);
                  const value = row.points[row.points.length - 1][1];
                  const year = row.points.at(-5)?.[1];
                  return (
                    <button
                      key={row.key}
                      type="button"
                      aria-pressed={!off}
                      onClick={() =>
                        setHidden(
                          off
                            ? hidden.filter((key) => key !== row.key)
                            : [...hidden, row.key],
                        )
                      }
                    >
                      <span>
                        <i style={{ background: color }} />
                        {shortNames[row.key] ?? row.name}
                      </span>
                      <b>{value.toFixed(2)}%</b>
                      <small>
                        {year === undefined
                          ? "—"
                          : `${signed(value - year, 2)} pp on year`}
                      </small>
                    </button>
                  );
                })}
              </div>
              <MacroChart
                label="Overdue loans at US banks"
                period="month"
                recessions={result.data.recessions}
                rows={joinSeries(
                  Object.fromEntries(
                    shown.map(({ row }) => [
                      row.key,
                      within(row.points, range),
                    ]),
                  ),
                )}
                series={shown.map(({ row, color }) => ({
                  key: row.key,
                  name: shortNames[row.key] ?? row.name,
                  color,
                  format: (value) => `${value.toFixed(1)}%`,
                }))}
              />
              <p className="term-source">
                Federal Reserve, all commercial banks, seasonally adjusted, via
                FRED · shaded: recessions ·{" "}
                <Outside href="https://en.macromicro.me/collections/34/us-stock-relative/168/us-delinquency-rate">
                  MacroMicro
                </Outside>
              </p>
            </>
          );
        }}
      </Gate>
    </Section>
  );
}

function EarningsRevisions({ select }: { select: (symbol: string) => void }) {
  const state = useAlt<Revisions>("market.revisions", {}, HOUR);
  const [side, setSide] = useState<"raised" | "cut">("raised");
  return (
    <Gate state={state}>
      {(result) => {
        const { companies } = result.data;
        const sectors = revisionsBySector(companies);
        const up = companies.reduce((sum, row) => sum + row.up, 0);
        const down = companies.reduce((sum, row) => sum + row.down, 0);
        const ranked = companies
          .filter((row) => row.change90 !== null)
          .toSorted(
            (a, b) =>
              ((b.change90 ?? 0) - (a.change90 ?? 0)) *
              (side === "raised" ? 1 : -1),
          )
          .slice(0, 12);
        return (
          <div className="macro-split">
            <Section
              title="Earnings revisions"
              subtitle={`Next year’s estimates for the ${companies.length} largest US companies`}
            >
              <div className="stat-row">
                <Figure
                  lead
                  label="Raises less cuts, 30 days"
                  value={
                    up + down
                      ? signedPercent(((up - down) / (up + down)) * 100, 0)
                      : "—"
                  }
                  tone={tone(up - down)}
                  sub={`${up} raised, ${down} cut`}
                />
              </div>
              <ul className="macro-misses">
                {sectors.map((row) => (
                  <li key={row.sector}>
                    <span>
                      {row.sector}{" "}
                      <small className="muted">{row.companies}</small>
                    </span>
                    <span className="macro-miss" aria-hidden>
                      <i
                        data-down={(row.breadth ?? 0) < 0 || undefined}
                        style={{
                          left: `${(row.breadth ?? 0) < 0 ? 50 + (row.breadth ?? 0) / 2 : 50}%`,
                          width: `${Math.abs(row.breadth ?? 0) / 2}%`,
                        }}
                      />
                    </span>
                    <b className={tone(row.breadth)}>
                      {signedPercent(row.breadth, 0)}
                    </b>
                    <small
                      className="muted"
                      title="Change in estimated earnings over 90 days"
                    >
                      {signedPercent(row.change90)}
                    </small>
                  </li>
                ))}
              </ul>
              <p className="term-source">
                Bars: raises less cuts as a share of all changes. Right: how far
                estimates moved in 90 days, weighted by market cap.
              </p>
              <Provenance result={result} />
            </Section>
            <Section
              title="Largest moves, 90 days"
              actions={
                <Segment
                  label="Direction"
                  value={side}
                  onChange={setSide}
                  options={[
                    ["raised", "Raised"],
                    ["cut", "Cut"],
                  ]}
                />
              }
            >
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Ticker</th>
                    <th className="num">30 days</th>
                    <th className="num">90 days</th>
                    <th className="num">Raised / cut</th>
                  </tr>
                </thead>
                <tbody>
                  {ranked.map((row) => (
                    <tr key={row.symbol}>
                      <td>
                        <button
                          type="button"
                          className="security-link"
                          title={row.name}
                          onClick={() => select(row.symbol)}
                        >
                          {row.symbol}
                        </button>
                      </td>
                      <td className={`num ${tone(row.change30)}`}>
                        {signedPercent(row.change30)}
                      </td>
                      <td className={`num ${tone(row.change90)}`}>
                        {signedPercent(row.change90)}
                      </td>
                      <td className="num">
                        {row.up} / {row.down}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Section>
          </div>
        );
      }}
    </Gate>
  );
}

export function MarketChartsMonitor({
  select,
}: {
  select: (symbol: string) => void;
}) {
  const [tab, setTab] = useState<
    "margin" | "loans" | "surprises" | "revisions"
  >("margin");
  return (
    <div className="term-stack macro-scope">
      <div className="term-toolbar">
        <Segment
          label="Chart"
          value={tab}
          onChange={setTab}
          options={[
            ["margin", "Margin debt"],
            ["loans", "Overdue loans"],
            ["surprises", "Economic surprises"],
            ["revisions", "Earnings revisions"],
          ]}
        />
      </div>
      {tab === "margin" ? <Margin /> : null}
      {tab === "loans" ? <Delinquency /> : null}
      {tab === "surprises" ? <SurprisesView /> : null}
      {tab === "revisions" ? <EarningsRevisions select={select} /> : null}
    </div>
  );
}
