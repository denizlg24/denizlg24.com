"use client";

import { LABEL_CLASS } from "@repo/console/page";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@repo/ui/chart";
import { cn } from "@repo/ui/utils";
import { Table2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { axisUnit, formatUnit, type Unit } from "@/lib/format";
import { DAY } from "@/lib/range";
import { formatMoment, useZone } from "./time";

export type ChartRow = { at: number } & Record<string, number | null>;

export interface Series {
  key: string;
  label: string;
  /** A CSS colour: a series token, or a status token for a state. */
  color: string;
  as?: "bar" | "line" | "area";
}

function axisLabel(at: number, span: number, zone: string | undefined): string {
  if (span > 2 * DAY) return formatMoment(at, zone, "day");
  return formatMoment(at, zone, "clock").slice(0, 5);
}

/**
 * One measure over time: bars stack, lines overlay. Every chart of a page
 * shares its crosshair, a click opens the traces of that bucket, and the
 * table toggle shows the same numbers as text.
 */
export function TimeChart({
  label,
  value,
  rows,
  series,
  unit,
  bucket,
  drill,
  limit,
  max,
  height = 156,
  className,
}: {
  label: string;
  /** The headline number beside the label. */
  value?: ReactNode;
  rows: readonly ChartRow[];
  series: readonly Series[];
  unit: Unit;
  bucket: number;
  /** Filters for the traces a click opens; no click without it. */
  drill?: Record<string, string>;
  limit?: { value: number; label: string };
  max?: number;
  height?: number;
  className?: string;
}) {
  const router = useRouter();
  const zone = useZone();
  const [table, setTable] = useState(false);
  const first = rows[0]?.at ?? 0;
  const last = rows.at(-1)?.at ?? 0;
  const span = last - first;
  const config: ChartConfig = Object.fromEntries(
    series.map((entry) => [
      entry.key,
      { label: entry.label, color: entry.color },
    ]),
  );
  const empty = rows.every((row) => series.every((entry) => !row[entry.key]));
  const open = (raw: string | number | undefined) => {
    const at = Number(raw);
    if (!drill || raw === undefined || !Number.isFinite(at)) return;
    const params = new URLSearchParams(drill);
    params.set("from", String(at));
    params.set("to", String(at + bucket));
    router.push(`/traces?${params}`);
  };

  return (
    <figure className={cn("flex min-w-0 flex-col gap-2", className)}>
      <figcaption className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1">
        <span className={LABEL_CLASS}>{label}</span>
        {value ? (
          <span className="text-xs tabular-nums text-accent-strong">
            {value}
          </span>
        ) : null}
        <button
          type="button"
          aria-pressed={table}
          aria-label={`${label} as a table`}
          onClick={() => setTable((current) => !current)}
          className={cn(
            "flex size-6 items-center justify-center rounded-md text-muted-foreground/60 transition-colors hover:bg-surface hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            table && "bg-surface text-accent-strong",
          )}
        >
          <Table2 className="size-3" />
        </button>
        <span className="flex-1" />
        {series.length > 1
          ? series.map((entry) => (
              <span
                key={entry.key}
                className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
              >
                <span
                  aria-hidden
                  className={cn(
                    "rounded-[2px]",
                    entry.as === "line" ? "h-0.5 w-3" : "size-2",
                  )}
                  style={{ background: entry.color }}
                />
                {entry.label}
              </span>
            ))
          : null}
        {limit ? (
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
            <span
              aria-hidden
              className="w-3 border-t border-dashed border-muted-foreground"
            />
            {limit.label} {formatUnit(limit.value, unit)}
          </span>
        ) : null}
      </figcaption>
      {table ? (
        <div className="overflow-auto" style={{ height }}>
          <table className="w-full text-xs tabular-nums">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-1 font-normal">Time</th>
                {series.map((entry) => (
                  <th key={entry.key} className="py-1 text-right font-normal">
                    {entry.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows
                .filter((row) =>
                  series.some((entry) => row[entry.key] !== null),
                )
                .toReversed()
                .map((row) => (
                  <tr key={row.at} className="border-b border-border/50">
                    <td className="py-1 text-muted-foreground">
                      {formatMoment(row.at, zone)}
                    </td>
                    {series.map((entry) => {
                      const cell = row[entry.key];
                      return (
                        <td
                          key={entry.key}
                          className="py-1 text-right text-accent-strong"
                        >
                          {cell === null || cell === undefined
                            ? "—"
                            : formatUnit(cell, unit)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative" style={{ height }}>
          <ChartContainer
            config={config}
            className={cn(
              "aspect-auto h-full w-full",
              drill && "[&_.recharts-surface]:cursor-pointer",
            )}
          >
            <ComposedChart
              accessibilityLayer
              data={[...rows]}
              syncId="time"
              syncMethod="value"
              margin={{ left: 0, right: 4, top: 6, bottom: 0 }}
              barCategoryGap={span / bucket > 40 ? 1 : 2}
              onClick={(state) => open(state?.activeLabel)}
            >
              <CartesianGrid
                vertical={false}
                stroke="var(--border)"
                strokeOpacity={0.6}
              />
              <XAxis
                dataKey="at"
                tickLine={false}
                tick={{ fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickMargin={6}
                minTickGap={44}
                height={26}
                tickFormatter={(at: number) => axisLabel(at, span, zone)}
              />
              <YAxis
                tickLine={false}
                tick={{ fill: "var(--muted-foreground)" }}
                axisLine={false}
                width={52}
                tickMargin={4}
                tickCount={4}
                domain={[0, max ?? "auto"]}
                tickFormatter={(tick: number) => axisUnit(tick, unit)}
              />
              <ChartTooltip
                isAnimationActive={false}
                cursor={{ fill: "var(--surface)", stroke: "var(--border)" }}
                content={
                  <ChartTooltipContent
                    labelFormatter={(_, payload) => {
                      const at = payload?.[0]?.payload?.at;
                      return typeof at === "number"
                        ? formatMoment(at, zone)
                        : null;
                    }}
                    formatter={(entry, name) => {
                      const item = series.find((one) => one.key === name);
                      return (
                        <div className="flex w-full items-center gap-2">
                          <span
                            aria-hidden
                            className="size-2 shrink-0 rounded-[2px]"
                            style={{ background: item?.color }}
                          />
                          <span className="text-muted-foreground">
                            {item?.label ?? name}
                          </span>
                          <span className="ml-auto pl-3 font-mono tabular-nums text-accent-strong">
                            {typeof entry === "number"
                              ? formatUnit(entry, unit)
                              : "—"}
                          </span>
                        </div>
                      );
                    }}
                  />
                }
              />
              {limit ? (
                <ReferenceLine
                  y={limit.value}
                  stroke="var(--muted-foreground)"
                  strokeDasharray="6 4"
                  ifOverflow="extendDomain"
                />
              ) : null}
              {series.map((entry) => {
                const color = `var(--color-${entry.key})`;
                if (entry.as === "line")
                  return (
                    <Line
                      key={entry.key}
                      dataKey={entry.key}
                      type="monotone"
                      stroke={color}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{
                        r: 4,
                        stroke: "var(--background)",
                        strokeWidth: 2,
                      }}
                      connectNulls
                      isAnimationActive={false}
                    />
                  );
                if (entry.as === "area")
                  return (
                    <Area
                      key={entry.key}
                      dataKey={entry.key}
                      type="monotone"
                      stroke={color}
                      strokeWidth={1.5}
                      fill={color}
                      fillOpacity={0.12}
                      dot={false}
                      isAnimationActive={false}
                    />
                  );
                return (
                  <Bar
                    key={entry.key}
                    dataKey={entry.key}
                    stackId="stack"
                    fill={color}
                    maxBarSize={24}
                    isAnimationActive={false}
                  />
                );
              })}
            </ComposedChart>
          </ChartContainer>
          {empty ? (
            <span className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
              No data
            </span>
          ) : null}
        </div>
      )}
    </figure>
  );
}

/** A trend too small for axes: the numbers sit beside it. */
export function Sparkline({
  values,
  label,
  className,
}: {
  values: readonly number[];
  label: string;
  className?: string;
}) {
  const top = Math.max(...values, 1);
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("flex h-5 items-end gap-px", className)}
    >
      {values.map((value, index) => (
        <span
          key={index}
          className={cn(
            "min-w-0 flex-1 rounded-t-[1px]",
            value > 0 ? "bg-series-1" : "bg-border/60",
          )}
          style={{
            height: value > 0 ? `${Math.max(8, (value / top) * 100)}%` : 1,
          }}
        />
      ))}
    </span>
  );
}
