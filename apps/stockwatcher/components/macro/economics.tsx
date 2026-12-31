"use client";

import { Download } from "lucide-react";
import { Fragment, type ReactNode, useMemo, useRef, useState } from "react";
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
import { Gate, Provenance, Segment, useAlt } from "@/components/alt/market";
import { Empty } from "@/components/shared";
import { Button } from "@/components/ui/button";
import type {
  MacroBoard,
  MacroPoint,
  MacroSeriesRow,
  MarginRow,
  Surprises,
} from "@/lib/alt/macro/types";
import { downloadCsv } from "@/lib/export";
import {
  before,
  type HistoryRange,
  historyRanges,
  leadLag,
  standing,
  strongest,
  within,
  yearChange,
  zScores,
} from "@/lib/macro";
import { tone } from "@/lib/utils";
import {
  axisTick,
  dayLabel,
  Figure,
  joinSeries,
  Legend,
  MacroChart,
  monthLabel,
  Outside,
  RangeStrip,
  Section,
  Spark,
  shortDay,
  signed,
  Tip,
} from "./chart";

const HOUR = 3_600_000;
const ranges = historyRanges.map((range) => [range, range] as const);
export const reading = (value: number, digits: number) =>
  value
    .toLocaleString("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    })
    .replace("-", "−");
export const useMacroBoard = () => useAlt<MacroBoard>("macro.board", {}, HOUR);

/** Better or worse for growth, where the series has a good direction. */
const verdict = (row: MacroSeriesRow, change: number | null | undefined) =>
  row.higherIsBetter === null || !change
    ? "neutral"
    : tone(row.higherIsBetter ? change : -change);
/** The consensus for the reading on screen, not for an older one. */
export const latestSurprise = (row: MacroSeriesRow) => {
  const last = row.consensus.at(-1);
  return last && last.period === row.points.at(-1)?.[0]
    ? last.actual - last.forecast
    : null;
};
const daily = (row: MacroSeriesRow) =>
  row.points.length > 1 &&
  Date.parse(row.points[row.points.length - 1][0]) -
    Date.parse(row.points[row.points.length - 2][0]) <
    20 * 86_400_000;
const periodLabel = (row: MacroSeriesRow, date: string) =>
  daily(row) ? dayLabel(date) : monthLabel(date);

type Choose = (key: string) => void;

function IndicatorTable({
  board,
  selected,
  select,
}: {
  board: MacroBoard;
  selected: string;
  select: Choose;
}) {
  const groups = [...new Set(board.series.map((row) => row.group))];
  return (
    <div className="desk-table-wrap">
      <table className="data-table macro-table">
        <thead>
          <tr>
            <th>Indicator</th>
            <th className="num">Latest</th>
            <th className="num">Change</th>
            <th className="num" title="Reading less the economists' consensus">
              vs forecast
            </th>
            <th className="num macro-extra">Year ago</th>
            <th title="Where the reading sits between its five-year low and high">
              5Y range
            </th>
            <th className="macro-extra">2 years</th>
            <th className="num macro-extra">Period</th>
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group}>
            <tr className="group-row">
              <th colSpan={8}>{group}</th>
            </tr>
            {board.series
              .filter((row) => row.group === group)
              .map((row) => {
                const [date, value] = row.points[row.points.length - 1];
                const change = value - row.points[row.points.length - 2][1];
                const surprise = latestSurprise(row);
                const five = standing(within(row.points, "5Y"));
                const yearAgo = before(row.points, 365);
                return (
                  <tr
                    key={row.key}
                    data-selected={row.key === selected || undefined}
                    onClick={() => select(row.key)}
                  >
                    <td>
                      <button
                        type="button"
                        className="macro-name"
                        aria-pressed={row.key === selected}
                        onClick={() => select(row.key)}
                      >
                        {row.name}
                      </button>{" "}
                      <small className="muted">{row.unit}</small>
                    </td>
                    <td className="num">
                      <b>{reading(value, row.digits)}</b>
                    </td>
                    <td className={`num ${verdict(row, change)}`}>
                      {signed(change, row.digits)}
                    </td>
                    <td className={`num ${verdict(row, surprise)}`}>
                      {signed(surprise, row.digits)}
                    </td>
                    <td className="num macro-extra">
                      {yearAgo === null ? "—" : reading(yearAgo, row.digits)}
                    </td>
                    <td>
                      {five ? (
                        <RangeStrip
                          {...five}
                          value={value}
                          title={`Five years: ${reading(five.low, row.digits)} to ${reading(five.high, row.digits)}`}
                        />
                      ) : null}
                    </td>
                    <td className="macro-extra">
                      <Spark
                        points={row.points.slice(daily(row) ? -104 : -24)}
                      />
                    </td>
                    <td className="num muted macro-extra">
                      {periodLabel(row, date)}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        ))}
      </table>
    </div>
  );
}

const views = [
  ["level", "Level"],
  ["year", "Change on year"],
  ["z", "Z-score"],
] as const;
type View = (typeof views)[number][0];

function IndicatorDetail({
  row,
  board,
  compare,
}: {
  row: MacroSeriesRow;
  board: MacroBoard;
  compare: () => void;
}) {
  const [range, setRange] = useState<HistoryRange>("5Y");
  const [view, setView] = useState<View>("level");
  const windowed = useMemo(() => within(row.points, range), [row, range]);
  const shown = useMemo(
    () =>
      view === "level"
        ? windowed
        : view === "z"
          ? zScores(windowed)
          : within(yearChange(row.points), range),
    [windowed, view, row, range],
  );
  const stats = standing(windowed);
  const [date, value] = row.points[row.points.length - 1];
  const format = (number: number) =>
    view === "z" ? `${signed(number, 1)}σ` : reading(number, row.digits);
  const forecasts = useMemo(
    () =>
      row.consensus.map(
        ({ period, forecast }): MacroPoint => [period, forecast],
      ),
    [row],
  );
  const first = shown[0]?.[0] ?? "";
  const withForecast = view === "level" && forecasts.length > 0;
  const series = [
    {
      key: "value",
      name: row.name,
      color: "var(--chart-1)",
      format,
    },
    ...(withForecast
      ? [
          {
            key: "forecast",
            name: "Forecast",
            color: "var(--chart-2)",
            dashed: true,
            format,
          },
        ]
      : []),
  ];
  const released = row.consensus.slice(-12).reverse();
  const beats = released.filter((item) => item.actual > item.forecast).length;
  return (
    <Section
      className="macro-detail"
      title={row.name}
      subtitle={`${row.unit} · ${periodLabel(row, date)}`}
      actions={
        <>
          <Button variant="ghost" size="xs" onClick={compare}>
            Compare
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Download ${row.name} as CSV`}
            title="Download CSV"
            onClick={() =>
              downloadCsv(
                row.points.map(([day, reading]) => ({
                  date: day,
                  value: reading,
                  forecast:
                    row.consensus.find((item) => item.period === day)
                      ?.forecast ?? "",
                  unit: row.unit,
                  source: row.source,
                })),
                row.key,
              )
            }
          >
            <Download />
          </Button>
        </>
      }
    >
      <div className="stat-row">
        <Figure lead label="Latest" value={reading(value, row.digits)} />
        {stats ? (
          <>
            <Figure
              label={`${range} average`}
              value={reading(stats.mean, row.digits)}
              sub={`${reading(stats.low, row.digits)} to ${reading(stats.high, row.digits)}`}
            />
            <Figure
              label="Percentile"
              value={`${Math.round(stats.percentile)}%`}
              sub={
                stats.z === null
                  ? undefined
                  : `${signed(stats.z)}σ from average`
              }
            />
          </>
        ) : null}
        {released.length ? (
          <Figure
            label="Above forecast"
            value={`${beats} of ${released.length}`}
            sub="latest releases"
          />
        ) : null}
      </div>
      <div className="term-toolbar">
        <Segment label="View" value={view} options={views} onChange={setView} />
        <Segment
          label="Range"
          value={range}
          options={ranges}
          onChange={setRange}
        />
      </div>
      {shown.length > 1 ? (
        <MacroChart
          label={`${row.name}, ${range}`}
          rows={joinSeries({
            value: shown,
            ...(withForecast
              ? { forecast: forecasts.filter(([day]) => day >= first) }
              : {}),
          })}
          series={series}
          recessions={board.recessions}
          period={daily(row) ? "day" : "month"}
          levels={
            view === "level"
              ? row.threshold === null
                ? []
                : [
                    {
                      value: row.threshold,
                      label: row.threshold ? String(row.threshold) : undefined,
                    },
                  ]
              : [{ value: 0 }]
          }
        />
      ) : (
        <Empty title="Too little history for this view" />
      )}
      <p className="term-source">
        <Outside href={row.url}>{row.source}</Outside>
        {row.link ? (
          <>
            {" · "}
            <Outside href={row.link}>Trading Economics</Outside>
          </>
        ) : null}
        {" · shaded: US recessions"}
      </p>
      {released.length ? (
        <div className="macro-releases">
          <table className="data-table">
            <thead>
              <tr>
                <th>Period</th>
                <th className="num">Released</th>
                <th className="num">Actual</th>
                <th className="num">Forecast</th>
                <th className="num">Surprise</th>
              </tr>
            </thead>
            <tbody>
              {released.map((item) => (
                <tr key={item.period}>
                  <td>{monthLabel(item.period)}</td>
                  <td className="num muted">{dayLabel(item.released)}</td>
                  <td className="num">{reading(item.actual, row.digits)}</td>
                  <td className="num">{reading(item.forecast, row.digits)}</td>
                  <td
                    className={`num ${verdict(row, item.actual - item.forecast)}`}
                  >
                    {signed(item.actual - item.forecast, row.digits)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Section>
  );
}

export const sigma = (value: number) => `${signed(value, 1)}σ`;

export function SurprisesView() {
  const state = useAlt<Surprises>("macro.surprises", {}, HOUR);
  const [range, setRange] = useState<"1Y" | "3Y" | "Max">("1Y");
  const [kind, setKind] = useState<"all" | "growth" | "inflation">("all");
  return (
    <Gate state={state}>
      {(result) => {
        const { index, recent } = result.data;
        const last = index.at(-1);
        if (!last)
          return (
            <Empty title="Not enough releases yet">
              The index needs a few months of forecasts and results.
            </Empty>
          );
        const month = index.at(-22);
        const cut =
          range === "Max"
            ? ""
            : `${Number(last.date.slice(0, 4)) - Number(range[0])}${last.date.slice(4)}`;
        const listed = recent
          .filter((row) => kind === "all" || row.kind === kind)
          .slice(0, 24);
        return (
          <div className="macro-split">
            <Section
              title="Economic surprise index"
              subtitle="Whether US data beat or missed forecasts over the last 90 days"
              actions={
                <Segment
                  label="Range"
                  value={range}
                  onChange={setRange}
                  options={[
                    ["1Y", "1Y"],
                    ["3Y", "3Y"],
                    ["Max", "Max"],
                  ]}
                />
              }
            >
              <div className="stat-row">
                <Figure
                  lead
                  label="Growth"
                  value={signed(last.growth)}
                  tone={tone(last.growth)}
                  sub={`${signed(month?.growth)} a month ago`}
                />
                <Figure
                  lead
                  label="Inflation"
                  value={signed(last.inflation)}
                  sub={`${signed(month?.inflation)} a month ago`}
                />
              </div>
              <MacroChart
                label="Growth and inflation surprises"
                rows={index.filter((row) => row.date >= cut)}
                height={320}
                levels={[{ value: 0 }]}
                series={[
                  {
                    key: "growth",
                    name: "Growth",
                    color: "var(--chart-1)",
                    format: (value) => signed(value),
                  },
                  {
                    key: "inflation",
                    name: "Inflation",
                    color: "var(--chart-2)",
                    format: (value) => signed(value),
                  },
                ]}
              />
              <Legend
                series={[
                  { key: "g", name: "Growth", color: "var(--chart-1)" },
                  { key: "i", name: "Inflation", color: "var(--chart-2)" },
                ]}
              />
              <p className="term-source">
                +100 means releases beat forecasts by as much as they usually
                miss, on average. Major releases weigh up to three times more,
                and a release counts half as much after 30 days. Citi’s index
                follows the same idea but is licensed, so levels differ:{" "}
                <Outside href="https://en.macromicro.me/collections/34/us-stock-relative/55674/us-citi-surprise-index-earnings-revision">
                  MacroMicro’s chart
                </Outside>
                .
              </p>
              <Provenance result={result} />
            </Section>
            <Section
              title="Latest results"
              subtitle="The miss, against that release’s usual miss"
              actions={
                <Segment
                  label="Kind"
                  value={kind}
                  onChange={setKind}
                  options={[
                    ["all", "All"],
                    ["growth", "Growth"],
                    ["inflation", "Inflation"],
                  ]}
                />
              }
            >
              <ul className="macro-misses macro-dated">
                {listed.map((row) => (
                  <li key={`${row.released}${row.event}`}>
                    <small className="muted">{shortDay(row.released)}</small>
                    <span title={row.event}>{row.event}</span>
                    <span className="macro-miss" aria-hidden>
                      <i
                        data-kind={row.kind}
                        data-down={row.score < 0 || undefined}
                        style={{
                          left: `${row.score < 0 ? 50 + (row.score / 3) * 50 : 50}%`,
                          width: `${(Math.abs(row.score) / 3) * 50}%`,
                        }}
                      />
                    </span>
                    <b className={row.kind === "growth" ? tone(row.score) : ""}>
                      {signed(row.score)}×
                    </b>
                  </li>
                ))}
              </ul>
            </Section>
          </div>
        );
      }}
    </Gate>
  );
}

const STOCKS = "sp500";

function CompareView({
  board,
  first,
  second,
  setFirst,
  setSecond,
}: {
  board: MacroBoard;
  first: string;
  second: string;
  setFirst: Choose;
  setSecond: Choose;
}) {
  const [range, setRange] = useState<HistoryRange>("10Y");
  const [scale, setScale] = useState<"level" | "z">("level");
  const margin = useAlt<MarginRow[]>("market.margin", {}, HOUR);
  const options = useMemo(() => {
    const stocks = (margin.data?.data ?? []).flatMap(
      ({ month, stocks }): MacroPoint[] =>
        stocks === null ? [] : [[`${month}-01`, stocks]],
    );
    return [
      ...(stocks.length
        ? [
            {
              key: STOCKS,
              name: "S&P 500, change on year",
              unit: "%",
              digits: 1,
              points: stocks.flatMap(([date, value], i): MacroPoint[] =>
                i < 12 ? [] : [[date, (value / stocks[i - 12][1] - 1) * 100]],
              ),
            },
            {
              key: "sp500-level",
              name: "S&P 500",
              unit: "points",
              digits: 0,
              points: stocks,
            },
          ]
        : []),
      ...board.series,
    ];
  }, [board, margin.data]);
  const a = options.find((row) => row.key === first) ?? options[0];
  const b =
    options.find((row) => row.key === second && row !== a) ??
    options.find((row) => row !== a);
  const pair = useMemo(() => {
    if (!a || !b) return null;
    const from =
      [within(a.points, range)[0]?.[0], within(b.points, range)[0]?.[0]]
        .filter((date) => date !== undefined)
        .sort()
        .at(-1) ?? "";
    const cut = (points: MacroPoint[]) =>
      points.filter(([date]) => date >= from);
    const lags = leadLag(cut(a.points), cut(b.points));
    return { a: cut(a.points), b: cut(b.points), lags, best: strongest(lags) };
  }, [a, b, range]);
  if (!a || !b || !pair) return null;
  const now = pair.lags.find((row) => row.lag === 0);
  const { best } = pair;
  const chooser = (
    value: string,
    label: string,
    color: string,
    onChange: Choose,
  ) => (
    <label className="macro-choose">
      <i style={{ background: color }} />
      <select
        className="studio-select"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((row) => (
          <option key={row.key} value={row.key}>
            {row.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <div className="row-actions">
          {chooser(a.key, "First series", "var(--chart-1)", setFirst)}
          {chooser(b.key, "Second series", "var(--chart-2)", setSecond)}
        </div>
        <div className="row-actions">
          <Segment
            label="Scale"
            value={scale}
            onChange={setScale}
            options={[
              ["level", "Own axes"],
              ["z", "Z-scores"],
            ]}
          />
          <Segment
            label="Range"
            value={range}
            options={ranges}
            onChange={setRange}
          />
        </div>
      </div>
      <MacroChart
        label={`${a.name} against ${b.name}`}
        height={320}
        period="month"
        recessions={board.recessions}
        levels={scale === "z" ? [{ value: 0 }] : []}
        rows={joinSeries(
          scale === "z"
            ? { a: zScores(pair.a), b: zScores(pair.b) }
            : { a: pair.a, b: pair.b },
        )}
        series={[
          {
            key: "a",
            name: a.name,
            color: "var(--chart-1)",
            axis: scale === "z" ? "right" : "left",
            format: (value) =>
              scale === "z" ? sigma(value) : reading(value, a.digits),
          },
          {
            key: "b",
            name: b.name,
            color: "var(--chart-2)",
            axis: "right",
            format: (value) =>
              scale === "z" ? sigma(value) : reading(value, b.digits),
          },
        ]}
      />
      <Section
        title="Which moves first"
        subtitle="Correlation when the second series is read some months later"
      >
        {best && now ? (
          <>
            <div className="stat-row">
              <Figure
                label="Same month"
                value={signed(now.correlation, 2)}
                sub={`${now.months} readings`}
              />
              <Figure
                label="Strongest"
                value={signed(best.correlation, 2)}
                sub={
                  best.lag === 0
                    ? "in the same month"
                    : best.lag > 0
                      ? `${a.name} ${best.lag} months ahead`
                      : `${b.name} ${-best.lag} months ahead`
                }
              />
            </div>
            <div style={{ height: 170 }}>
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <BarChart
                  data={pair.lags}
                  margin={{ top: 6, right: 0, left: 0, bottom: 0 }}
                >
                  <CartesianGrid vertical={false} stroke="var(--rule)" />
                  <XAxis
                    dataKey="lag"
                    tick={axisTick}
                    tickLine={false}
                    axisLine={false}
                    interval={2}
                    tickFormatter={(lag: number) =>
                      lag ? `${signed(lag, 0)}m` : "0"
                    }
                  />
                  <YAxis
                    orientation="right"
                    width={58}
                    domain={[-1, 1]}
                    ticks={[-1, -0.5, 0, 0.5, 1]}
                    tick={axisTick}
                    tickLine={false}
                    axisLine={false}
                  />
                  <ReferenceLine y={0} stroke="var(--strong-border)" />
                  <Tooltip
                    isAnimationActive={false}
                    cursor={{ fill: "var(--muted)" }}
                    content={({ active, label }) => {
                      const row = pair.lags.find((item) => item.lag === label);
                      return active && row ? (
                        <Tip
                          title={
                            row.lag
                              ? `${row.lag > 0 ? a.name : b.name} ${Math.abs(row.lag)} months ahead`
                              : "Same month"
                          }
                          rows={[
                            {
                              name: "Correlation",
                              value: signed(row.correlation, 2),
                            },
                            { name: "Readings", value: String(row.months) },
                          ]}
                        />
                      ) : null;
                    }}
                  />
                  <Bar
                    dataKey="correlation"
                    isAnimationActive={false}
                    maxBarSize={18}
                  >
                    {pair.lags.map((row) => (
                      <Cell
                        key={row.lag}
                        fill={
                          row.lag === best.lag
                            ? "var(--chart-1)"
                            : "var(--strong-border)"
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="term-source">
              Two series that both trend can correlate by chance. Prefer rates
              of change over levels, and a long range.
            </p>
          </>
        ) : (
          <Empty title="These two share too few months">
            Pick a longer range or another pair.
          </Empty>
        )}
      </Section>
    </div>
  );
}

export function EconomicsMonitor({ catalog }: { catalog: ReactNode }) {
  const [tab, setTab] = useState<"board" | "surprises" | "compare" | "fred">(
    "board",
  );
  const [selected, setSelected] = useState("ism-manufacturing-pmi");
  const [second, setSecond] = useState(STOCKS);
  const state = useMacroBoard();
  const top = useRef<HTMLDivElement>(null);
  const select = (key: string) => {
    setSelected(key);
    // The chart sits above the table on a phone, out of sight of the tapped row.
    if (window.matchMedia("(max-width: 900px)").matches)
      top.current?.scrollIntoView({ block: "start" });
  };
  return (
    <div ref={top} className="term-stack macro-scope">
      <div className="term-toolbar">
        <Segment
          label="Economics"
          value={tab}
          onChange={setTab}
          options={[
            ["board", "Indicators"],
            ["surprises", "Surprises"],
            ["compare", "Compare"],
            ["fred", "All FRED series"],
          ]}
        />
      </div>
      {tab === "fred" ? catalog : null}
      {tab === "surprises" ? <SurprisesView /> : null}
      {tab === "board" || tab === "compare" ? (
        <Gate state={state}>
          {(result) => {
            const board = result.data;
            const row =
              board.series.find((item) => item.key === selected) ??
              board.series[0];
            return (
              <Fragment>
                {tab === "board" ? (
                  <div className="macro-board">
                    <IndicatorTable
                      board={board}
                      selected={row.key}
                      select={select}
                    />
                    <IndicatorDetail
                      key={row.key}
                      row={row}
                      board={board}
                      compare={() => setTab("compare")}
                    />
                  </div>
                ) : (
                  <CompareView
                    board={board}
                    first={selected}
                    second={second}
                    setFirst={setSelected}
                    setSecond={setSecond}
                  />
                )}
                <Provenance
                  result={result}
                  detail={
                    board.missing.length
                      ? `unavailable: ${board.missing.join(", ")}`
                      : undefined
                  }
                />
              </Fragment>
            );
          }}
        </Gate>
      ) : null}
    </div>
  );
}
