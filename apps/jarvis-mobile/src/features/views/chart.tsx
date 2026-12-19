import { fonts, spacing, Text, useResolvedColors } from "@repo/native-ui";
import type { JarvisViewBlock } from "@repo/schemas";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { G, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import { compactNumber, niceTicks } from "./numbers";

type ChartBlock = Extract<JarvisViewBlock, { type: "chart" }>;

const HEIGHT = 168;
const LEFT = 40;
const RIGHT = 4;
const TOP = 8;
const BOTTOM = 20;

interface Series {
  label: string;
  values: (number | null)[];
  last: number | null;
}

function prepare(block: ChartBlock) {
  const categories: string[] = [];
  const seen = new Set<string>();
  for (const series of block.series) {
    for (const point of series.points) {
      if (seen.has(point.x)) continue;
      seen.add(point.x);
      categories.push(point.x);
    }
  }
  const index = new Map(categories.map((x, i) => [x, i]));
  const series: Series[] = block.series.map((entry) => {
    const values: (number | null)[] = categories.map(() => null);
    for (const point of entry.points) {
      const at = index.get(point.x);
      if (at !== undefined && Number.isFinite(point.y)) values[at] = point.y;
    }
    const last = [...values].reverse().find((v) => v !== null) ?? null;
    return { label: entry.label, values, last };
  });
  const all = series.flatMap((s) =>
    s.values.filter((v): v is number => v !== null),
  );
  return { categories, series, all };
}

function domain(values: number[], fromZero: boolean): [number, number] {
  if (values.length === 0) return [0, 1];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (fromZero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1;
    lo -= pad;
    hi += pad;
  }
  return [lo, hi];
}

function formatValue(value: number | null, unit: string | undefined) {
  if (value === null) return "—";
  const text = value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return unit ? `${text} ${unit}` : text;
}

export function ChartBlockView({ block }: { block: ChartBlock }) {
  const palette = useResolvedColors();
  const seriesColors = [
    palette.tint,
    palette.info,
    palette.onBreak,
    palette.secondaryLabel,
  ];
  const [width, setWidth] = useState(0);
  const { categories, series, all } = prepare(block);
  const fromZero = block.kind !== "line";
  const [rawLo, rawHi] = domain(all, fromZero);
  const ticks = niceTicks(rawLo, rawHi);
  const lo = Math.min(ticks[0] ?? rawLo, rawLo);
  const hi = Math.max(ticks[ticks.length - 1] ?? rawHi, rawHi);

  const plotW = Math.max(1, width - LEFT - RIGHT);
  const plotH = HEIGHT - TOP - BOTTOM;
  const y = (value: number) => TOP + plotH - ((value - lo) / (hi - lo)) * plotH;
  const n = categories.length;
  const band = plotW / Math.max(1, n);
  const xAt = (i: number) =>
    block.kind === "bar"
      ? LEFT + band * i + band / 2
      : n <= 1
        ? LEFT + plotW / 2
        : LEFT + (plotW * i) / (n - 1);
  const baseline = y(Math.min(Math.max(0, lo), hi));

  const linePath = (values: (number | null)[]) => {
    let d = "";
    let pen = false;
    values.forEach((value, i) => {
      if (value === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${xAt(i).toFixed(1)},${y(value).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const areaPath = (values: (number | null)[]) => {
    const present = values
      .map((value, i) => (value === null ? null : { i, value }))
      .filter((p): p is { i: number; value: number } => p !== null);
    const first = present[0];
    const last = present[present.length - 1];
    if (!first || !last) return "";
    const top = present
      .map((p, k) => `${k === 0 ? "M" : "L"}${xAt(p.i)},${y(p.value)}`)
      .join("");
    return `${top}L${xAt(last.i)},${baseline}L${xAt(first.i)},${baseline}Z`;
  };

  const xLabels =
    n === 0
      ? []
      : n < 3
        ? categories.map((label, i) => ({ label, i }))
        : [0, Math.floor((n - 1) / 2), n - 1].map((i) => ({
            label: categories[i] ?? "",
            i,
          }));

  const groupW = band * 0.72;
  const barW = Math.max(1, groupW / Math.max(1, series.length) - 1);

  const summary = series
    .map((s) => `${s.label} ${formatValue(s.last, block.unit)}`)
    .join(", ");

  return (
    <View
      accessible
      accessibilityLabel={`${block.kind} chart. ${summary}`}
      style={styles.root}
    >
      <View style={styles.legend}>
        {series.map((s, index) => (
          <View key={`${s.label}-${index}`} style={styles.legendItem}>
            <View
              style={[
                styles.swatch,
                { backgroundColor: seriesColors[index] ?? palette.label },
              ]}
            />
            <Text variant="caption1" tone="secondary" numberOfLines={1}>
              {s.label}
            </Text>
            <Text variant="caption1" weight="semibold" figure>
              {formatValue(s.last, block.unit)}
            </Text>
          </View>
        ))}
      </View>
      <View
        style={{ height: HEIGHT }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      >
        {width > 0 && n > 0 ? (
          <Svg width={width} height={HEIGHT}>
            {ticks.map((tick) => (
              <Line
                key={`grid-${tick}`}
                x1={LEFT}
                x2={width - RIGHT}
                y1={y(tick)}
                y2={y(tick)}
                stroke={palette.separator}
                strokeWidth={tick === 0 ? 1 : 0.5}
              />
            ))}
            {ticks.map((tick) => (
              <SvgText
                key={`tick-${tick}`}
                x={LEFT - 6}
                y={y(tick) + 3.5}
                fontSize={10}
                fontFamily={fonts.regular}
                fill={palette.tertiaryLabel}
                textAnchor="end"
              >
                {compactNumber(tick)}
              </SvgText>
            ))}
            {block.kind === "bar"
              ? series.flatMap((s, si) =>
                  s.values.map((value, i) => {
                    if (value === null) return null;
                    const top = Math.min(y(value), baseline);
                    const x =
                      LEFT + band * i + (band - groupW) / 2 + si * (barW + 1);
                    return (
                      <Rect
                        key={`bar-${si}-${i}`}
                        x={x}
                        y={top}
                        width={barW}
                        height={Math.max(1, Math.abs(baseline - y(value)))}
                        rx={Math.min(2, barW / 2)}
                        fill={seriesColors[si] ?? palette.label}
                      />
                    );
                  }),
                )
              : series.map((s, si) => {
                  const color = seriesColors[si] ?? palette.label;
                  return (
                    <G key={`series-${si}`}>
                      {block.kind === "area" ? (
                        <Path
                          d={areaPath(s.values)}
                          fill={color}
                          fillOpacity={series.length > 1 ? 0.12 : 0.18}
                        />
                      ) : null}
                      <Path
                        d={linePath(s.values)}
                        stroke={color}
                        strokeWidth={1.75}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        fill="none"
                      />
                    </G>
                  );
                })}
            {xLabels.map(({ label, i }, k) => (
              <SvgText
                key={`x-${i}`}
                x={xAt(i)}
                y={HEIGHT - 4}
                fontSize={10}
                fontFamily={fonts.regular}
                fill={palette.tertiaryLabel}
                textAnchor={
                  block.kind === "bar" || xLabels.length === 1
                    ? "middle"
                    : k === 0
                      ? "start"
                      : k === xLabels.length - 1
                        ? "end"
                        : "middle"
                }
              >
                {label}
              </SvgText>
            ))}
          </Svg>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.sm },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
  legendItem: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  swatch: { width: 10, height: 2, borderRadius: 1 },
});
