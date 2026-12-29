"use client";

import { type ChartConfig, ChartContainer, ChartTooltip } from "@repo/ui/chart";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { DASH, formatCount, formatSlack, shortCommit } from "./format";
import type { Trend, TrendPoint } from "./jobs";
import { LABEL_CLASS } from "./marks";

const CONFIG = {
  value: {
    label: "Value",
    theme: { light: "var(--chart-2)", dark: "var(--chart-1)" },
  },
} satisfies ChartConfig;

function TrendChart({
  label,
  points,
  field,
  format,
  zero = false,
}: {
  label: string;
  points: readonly TrendPoint[];
  field: "wnsNs" | "lut";
  format: (value: number) => string;
  /** Mark zero: the slack a design has to clear. */
  zero?: boolean;
}) {
  const data = points.map((point, index) => ({
    index,
    value: point[field],
  }));
  const measured = data.filter((point) => point.value !== null);
  if (measured.length < 2) return null;
  const latest = measured.at(-1)?.value ?? null;
  return (
    <figure className="flex min-w-0 flex-col gap-1">
      <figcaption className="flex items-baseline gap-2">
        <span className={LABEL_CLASS}>{label}</span>
        <span className="text-xs tabular-nums text-accent-strong">
          {latest === null ? DASH : format(latest)}
        </span>
      </figcaption>
      <ChartContainer config={CONFIG} className="aspect-auto h-28 w-full">
        <LineChart
          data={data}
          margin={{ top: 6, right: 8, bottom: 6, left: 0 }}
        >
          <CartesianGrid vertical={false} strokeOpacity={0.5} />
          <XAxis
            dataKey="index"
            type="number"
            hide
            domain={["dataMin", "dataMax"]}
          />
          <YAxis
            width={52}
            tickCount={3}
            interval={0}
            tickLine={false}
            axisLine={false}
            tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
            domain={["auto", "auto"]}
            tickFormatter={format}
          />
          {zero ? (
            <ReferenceLine
              y={0}
              stroke="var(--status-critical)"
              strokeDasharray="3 3"
              ifOverflow="hidden"
            />
          ) : null}
          <ChartTooltip
            cursor
            content={({ active, payload }) => {
              const index: unknown = payload?.[0]?.payload?.index;
              const point = typeof index === "number" ? points[index] : null;
              const value = point?.[field] ?? null;
              if (!active || !point || value === null) return null;
              return (
                <div className="rounded-md border bg-background px-2 py-1 text-xs shadow-md">
                  <p className="font-medium tabular-nums text-accent-strong">
                    {format(value)}
                  </p>
                  <p className="text-muted-foreground">
                    {point.title}
                    {point.commit ? (
                      <span className="font-mono">
                        {" "}
                        {shortCommit(point.commit)}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-muted-foreground">
                    {new Date(point.at).toLocaleString()}
                  </p>
                </div>
              );
            }}
          />
          <Line
            dataKey="value"
            type="linear"
            stroke="var(--color-value)"
            strokeWidth={2}
            dot={
              data.length <= 12 ? { r: 2.5, fill: "var(--color-value)" } : false
            }
            activeDot={{ r: 4 }}
            connectNulls
            isAnimationActive={false}
          />
        </LineChart>
      </ChartContainer>
    </figure>
  );
}

const STAGE = {
  synth: "synthesized",
  place: "placed",
  route: "routed",
} as const;

export function TrendCharts({ trend }: { trend: Trend }) {
  return (
    <div className="grid grid-cols-1 gap-x-10 gap-y-4 sm:grid-cols-2">
      <TrendChart
        zero
        label={`WNS ns, ${STAGE[trend.from]}`}
        points={trend.points}
        field="wnsNs"
        format={formatSlack}
      />
      <TrendChart
        label={`LUT, ${STAGE[trend.from]}`}
        points={trend.points}
        field="lut"
        format={formatCount}
      />
    </div>
  );
}
