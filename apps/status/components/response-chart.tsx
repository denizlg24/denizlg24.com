"use client";
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from "@repo/ui/chart";
import { ChartNoAxesColumn } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceArea,
  XAxis,
  YAxis,
} from "recharts";
import { useLocalZone } from "./time";

export type ChartPoint = {
  at: number;
  total: number;
  peak: number;
  dns: number | null;
  connection: number | null;
  tls: number | null;
  transfer: number | null;
};
/**
 * Stacked because the four phases sum to the request: reading the band widths
 * is reading where the time actually went, which a set of overlaid lines hides.
 */
const config = {
  dns: { label: "Name lookup", color: "var(--chart-5)" },
  connection: { label: "Connection", color: "var(--chart-6)" },
  tls: { label: "TLS handshake", color: "var(--chart-4)" },
  transfer: { label: "Data transfer", color: "var(--chart-1)" },
} satisfies ChartConfig;
const series = Object.keys(config) as (keyof typeof config)[];
const duration = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}s` : `${Math.round(value)}ms`;

function niceCeiling(value: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * magnitude >= value) ?? 10;
  return step * magnitude;
}

export function ResponseChart({
  points,
  from,
  to,
  outages,
}: {
  points: ChartPoint[];
  from: number;
  to: number;
  outages: { from: number; to: number }[];
}) {
  const timeZone = useLocalZone();
  const span = to - from;
  const ceiling = niceCeiling(
    Math.max(
      1,
      ...points.map(
        (point) =>
          (point.dns ?? 0) +
          (point.connection ?? 0) +
          (point.tls ?? 0) +
          (point.transfer ?? 0),
      ),
    ),
  );
  const time = (at: number) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      ...(span > 86400_000
        ? { day: "numeric", month: "short" }
        : { hour: "2-digit", minute: "2-digit" }),
    }).format(at);
  if (!points.length)
    return (
      <div className="flex flex-col items-center gap-2 border-y py-12 text-center">
        <ChartNoAxesColumn
          aria-hidden
          className="size-5 text-muted-foreground/60"
        />
        <p className="text-sm text-muted-foreground">
          No response timings in this range
        </p>
      </div>
    );
  return (
    <ChartContainer config={config} className="aspect-[16/7] w-full">
      <AreaChart data={points} margin={{ left: 4, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="at"
          type="number"
          scale="time"
          domain={[from, to]}
          ticks={Array.from(
            { length: 7 },
            (_, index) => from + (span * index) / 6,
          )}
          tickLine={false}
          axisLine={false}
          tickMargin={8}
          minTickGap={40}
          tickFormatter={time}
        />
        <YAxis
          domain={[0, ceiling]}
          tickLine={false}
          axisLine={false}
          width={48}
          tickMargin={4}
          tickFormatter={duration}
        />
        {outages.map((outage) => {
          const x1 = Math.max(from, outage.from);
          const x2 = Math.min(to, outage.to);
          // A band that covers most of the range would tint the whole chart,
          // so long spans become a strip along the top instead.
          const strip = x2 - x1 > span * 0.5;
          return (
            <ReferenceArea
              key={`${outage.from}-${outage.to}`}
              x1={x1}
              x2={x2}
              {...(strip ? { y1: ceiling * 0.985, y2: ceiling } : {})}
              fill="var(--status-critical)"
              fillOpacity={strip ? 0.35 : 0.08}
              ifOverflow="hidden"
            />
          );
        })}
        <ChartTooltip
          content={
            <ChartTooltipContent
              indicator="line"
              labelFormatter={(_, payload) =>
                time(Number(payload?.[0]?.payload?.at ?? from))
              }
              formatter={(value, name) => (
                <div className="flex w-full items-center justify-between gap-4">
                  <span className="text-muted-foreground">
                    {config[name as keyof typeof config]?.label ?? name}
                  </span>
                  <span className="font-mono font-medium tabular-nums">
                    {typeof value === "number" ? duration(value) : "—"}
                  </span>
                </div>
              )}
            />
          }
        />
        {series.map((key) => (
          <Area
            key={key}
            dataKey={key}
            type="monotone"
            stackId="phase"
            stroke={`var(--color-${key})`}
            fill={`var(--color-${key})`}
            fillOpacity={0.25}
            strokeWidth={1.5}
            isAnimationActive={false}
            connectNulls={false}
            dot={false}
          />
        ))}
        <ChartLegend content={<ChartLegendContent />} />
      </AreaChart>
    </ChartContainer>
  );
}
