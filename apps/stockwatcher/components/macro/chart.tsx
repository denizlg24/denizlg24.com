"use client";

import type { ReactNode } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { MacroPoint } from "@/lib/alt/macro/types";

export const axisTick = { fill: "var(--muted-foreground)", fontSize: 11 };
export const palette = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--term-key)",
];
export const REST = "var(--strong-border)";

const monthTick = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});
const dayTick = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const dayLong = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const monthLong = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export const quarterLabel = (date: string) =>
  `Q${Math.ceil(Number(date.slice(5, 7)) / 3)} ${date.slice(0, 4)}`;
export const dayLabel = (date: string) =>
  dayLong.format(Date.parse(date.slice(0, 10)));
export const shortDay = (date: string) => dayTick.format(Date.parse(date));
export const monthLabel = (date: string) =>
  monthLong.format(Date.parse(`${date.slice(0, 7)}-01`));

export type ChartRow = { date: string } & Record<
  string,
  number | string | null | undefined
>;
export type ChartSeries = {
  key: string;
  name: string;
  color: string;
  kind?: "line" | "step" | "area" | "bar";
  axis?: "left" | "right";
  stack?: string;
  dashed?: boolean;
  /** Bars take the gain and loss colours. */
  signed?: boolean;
  format: (value: number) => string;
};

export function Tip({
  title,
  rows,
  note,
}: {
  title: string;
  rows: { name: string; value: string; color?: string }[];
  note?: string;
}) {
  return (
    <div className="chart-tip macro-tip">
      <span>{title}</span>
      {rows.map((row) => (
        <div key={row.name}>
          <span>
            {row.color ? <i style={{ background: row.color }} /> : null}
            {row.name}
          </span>
          <b>{row.value}</b>
        </div>
      ))}
      {note ? <p>{note}</p> : null}
    </div>
  );
}

export function Legend({
  series,
  children,
}: {
  series: Pick<ChartSeries, "key" | "name" | "color" | "dashed">[];
  children?: ReactNode;
}) {
  return (
    <ul className="macro-legend">
      {series.map((item) => (
        <li key={item.key}>
          <i
            data-dashed={item.dashed || undefined}
            style={{ color: item.color }}
          />
          {item.name}
        </li>
      ))}
      {children}
    </ul>
  );
}

/** Rows for one chart from series that may publish on different days. */
export function joinSeries(series: Record<string, MacroPoint[]>): ChartRow[] {
  const rows = new Map<string, ChartRow>();
  for (const [key, points] of Object.entries(series))
    for (const [date, value] of points) {
      const row = rows.get(date) ?? { date };
      row[key] = value;
      rows.set(date, row);
    }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Time runs along the bottom to scale, so a missing month shows as a gap in time. */
export function MacroChart({
  rows,
  series,
  recessions = [],
  levels = [],
  height = 300,
  period = "day",
  note,
  label,
}: {
  rows: ChartRow[];
  series: ChartSeries[];
  recessions?: [string, string][];
  levels?: { value: number; label?: string; axis?: "left" | "right" }[];
  height?: number;
  period?: "day" | "month" | "quarter";
  note?: (row: ChartRow) => string | undefined;
  label: string;
}) {
  const data = rows.map((row) => ({ ...row, time: Date.parse(row.date) }));
  const first = data[0]?.time ?? 0;
  const last = data.at(-1)?.time ?? 0;
  const left = series.filter((item) => item.axis === "left");
  const right = series.filter((item) => item.axis !== "left");
  const long = last - first > 200 * 86_400_000;
  const barred = series.some((item) => item.kind === "bar");
  const gap = data.length > 1 ? (last - first) / (data.length - 1) : 86_400_000;
  const axis = (side: "left" | "right", format: (value: number) => string) => (
    <YAxis
      yAxisId={side}
      orientation={side}
      width={58}
      domain={
        barred ? [(low: number) => Math.min(0, low), "auto"] : ["auto", "auto"]
      }
      tick={axisTick}
      tickFormatter={format}
      axisLine={false}
      tickLine={false}
      tickCount={6}
    />
  );
  return (
    <div
      className="macro-chart"
      style={{ height }}
      role="img"
      aria-label={label}
    >
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <ComposedChart
          data={data}
          margin={{ top: 10, right: 0, left: 0, bottom: 0 }}
          stackOffset="sign"
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--rule)"
            yAxisId={right.length ? "right" : "left"}
          />
          <XAxis
            dataKey="time"
            type="number"
            scale="time"
            domain={barred ? [first - gap / 2, last + gap / 2] : [first, last]}
            tick={axisTick}
            tickFormatter={(value: number) =>
              period === "quarter"
                ? quarterLabel(new Date(value).toISOString())
                : (long ? monthTick : dayTick).format(value)
            }
            minTickGap={48}
            axisLine={{ stroke: "var(--strong-border)" }}
            tickLine={false}
          />
          {left.length ? axis("left", left[0].format) : null}
          {right.length ? axis("right", right[0].format) : null}
          {recessions
            .filter(([, end]) => Date.parse(end) >= first)
            .filter(([start]) => Date.parse(start) <= last)
            .map(([start, end]) => (
              <ReferenceArea
                key={start}
                yAxisId={right.length ? "right" : "left"}
                x1={Math.max(first, Date.parse(start))}
                x2={Math.min(last, Date.parse(end))}
                fill="var(--muted-foreground)"
                fillOpacity={0.13}
                stroke="none"
              />
            ))}
          <Tooltip
            isAnimationActive={false}
            cursor={{ stroke: "var(--strong-border)" }}
            content={({ active, label: time }) => {
              const row = data.find((item) => item.time === time);
              if (!active || !row) return null;
              return (
                <Tip
                  title={
                    period === "quarter"
                      ? quarterLabel(row.date)
                      : period === "month"
                        ? monthLabel(row.date)
                        : dayLabel(row.date)
                  }
                  note={note?.(row)}
                  rows={series.flatMap((item) => {
                    const value = row[item.key as keyof typeof row];
                    return typeof value === "number"
                      ? [
                          {
                            name: item.name,
                            value: item.format(value),
                            color: item.color,
                          },
                        ]
                      : [];
                  })}
                />
              );
            }}
          />
          {levels.map((level) => (
            <ReferenceLine
              key={`${level.value}${level.label ?? ""}`}
              yAxisId={level.axis ?? (right.length ? "right" : "left")}
              y={level.value}
              stroke="var(--muted-foreground)"
              strokeDasharray={level.label ? "4 3" : undefined}
              strokeOpacity={0.7}
              label={
                level.label
                  ? {
                      value: level.label,
                      position: "insideTopLeft",
                      fill: "var(--muted-foreground)",
                      fontSize: 11,
                    }
                  : undefined
              }
            />
          ))}
          {series.map((item) => {
            const shared = {
              yAxisId: item.axis ?? "right",
              dataKey: item.key,
              name: item.name,
              isAnimationActive: false,
            } as const;
            if (item.kind === "bar")
              return (
                <Bar
                  key={item.key}
                  {...shared}
                  stackId={item.stack}
                  fill={item.color}
                  maxBarSize={26}
                >
                  {item.signed
                    ? data.map((row) => (
                        <Cell
                          key={row.date}
                          fill={
                            Number(row[item.key as keyof typeof row]) < 0
                              ? "var(--loss)"
                              : "var(--gain)"
                          }
                        />
                      ))
                    : null}
                </Bar>
              );
            if (item.kind === "area")
              return (
                <Area
                  key={item.key}
                  {...shared}
                  type="linear"
                  stackId={item.stack}
                  stroke={item.color}
                  strokeWidth={1}
                  fill={item.color}
                  fillOpacity={0.55}
                  activeDot={false}
                />
              );
            return (
              <Line
                key={item.key}
                {...shared}
                type={item.kind === "step" ? "stepAfter" : "linear"}
                stroke={item.color}
                strokeWidth={1.6}
                strokeDasharray={item.dashed ? "4 3" : undefined}
                dot={data.length < 4}
                activeDot={{ r: 3 }}
                connectNulls
              />
            );
          })}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/** A series' recent shape, in ink: up is not always good here. */
export function Spark({
  points,
  width = 92,
  height = 22,
}: {
  points: MacroPoint[];
  width?: number;
  height?: number;
}) {
  if (points.length < 2) return null;
  const values = points.map(([, value]) => value);
  const low = Math.min(...values);
  const span = Math.max(...values) - low || 1;
  const x = (i: number) => 2 + (i / (values.length - 1)) * (width - 5);
  const y = (value: number) =>
    height - 3 - ((value - low) / span) * (height - 6);
  return (
    <svg
      className="macro-spark"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
    >
      <path
        d={values
          .map(
            (value, i) =>
              `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(value).toFixed(1)}`,
          )
          .join("")}
      />
      <circle
        cx={x(values.length - 1)}
        cy={y(values[values.length - 1])}
        r="1.8"
      />
    </svg>
  );
}

/** Where the last reading sits between the window's low and high. */
export function RangeStrip({
  low,
  high,
  value,
  title,
}: {
  low: number;
  high: number;
  value: number;
  title: string;
}) {
  const at = high > low ? ((value - low) / (high - low)) * 100 : 50;
  return (
    <span className="macro-range" title={title}>
      <i style={{ left: `${at}%` }} />
    </span>
  );
}

export function Figure({
  label,
  value,
  sub,
  tone,
  lead = false,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  tone?: string;
  lead?: boolean;
}) {
  return (
    <div className={lead ? "figure figure-lg" : "figure"}>
      <span className="figure-label">{label}</span>
      <strong className={`figure-value ${tone ?? ""}`}>{value}</strong>
      {sub ? <span className="figure-sub">{sub}</span> : null}
    </div>
  );
}

export function Section({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`section ${className}`}>
      <header className="section-head">
        <div>
          <h2>{title}</h2>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {actions ? <div className="row-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function Outside({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a className="source-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export const signed = (value: number | null | undefined, digits = 1) =>
  value == null
    ? "—"
    : `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
export const signedPercent = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : `${signed(value, digits)}%`;
