import type { SobraOverview } from "@repo/schemas/sobra";
import * as Haptics from "expo-haptics";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Svg, { Circle, Line, Path } from "react-native-svg";
import {
  daysBetween,
  lastPeriodName,
  longDay,
  periodName,
  shortDay,
} from "@/lib/dates";
import { money } from "@/lib/money";
import { HAIRLINE, Text, useColors } from "@/ui";

const HEIGHT = 172;
const LABEL_WIDTH = 64;

/** A round step giving three or four lines under `top`. */
function stepFor(top: number): number {
  const rough = top / 4;
  const power = 10 ** Math.floor(Math.log10(Math.max(rough, 1)));
  return (
    [1, 2, 2.5, 5, 10].map((n) => n * power).find((step) => step >= rough) ??
    rough
  );
}

function path(points: readonly (readonly [number, number])[]): string {
  return points
    .map(
      ([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`,
    )
    .join("");
}

/** This month against its budget, its forecast and the month before. */
export function SpendingLine({ overview }: { overview: SobraOverview }) {
  const { period, line, currency, availableMinor, forecastMinor } = overview;
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const [touched, setTouched] = useState<number | null>(null);

  const lastDay = Math.max(1, line.length - 1);
  const now = Math.min(daysBetween(period.start, period.today), lastDay);
  const spentNow = line[now]?.spentMinor ?? overview.spentMinor;
  const end = Math.min(period.days - 1, lastDay);
  const before = line.flatMap(({ lastMinor }, index) =>
    lastMinor === null ? [] : [[index, lastMinor] as const],
  );
  const top =
    Math.max(
      availableMinor ?? 0,
      forecastMinor,
      spentNow,
      ...before.map(([, minor]) => minor),
      100,
    ) * 1.1;
  const step = stepFor(top);
  const ticks = Array.from(
    { length: Math.floor(top / step) },
    (_, index) => (index + 1) * step,
  );
  const x = (index: number) => 2 + (index / lastDay) * (width - 8);
  const y = (minor: number) => HEIGHT - (Math.max(0, minor) / top) * HEIGHT;

  const spent = line.flatMap(({ spentMinor }, index) =>
    spentMinor === null ? [] : [[x(index), y(spentMinor)] as const],
  );
  const over = availableMinor !== null && forecastMinor > availableMinor;
  const forecastColor = over ? colors.over : colors.primary;
  const forecastAt = (index: number) =>
    end === now
      ? forecastMinor
      : spentNow +
        ((forecastMinor - spentNow) * (Math.min(index, end) - now)) /
          (end - now);

  const touch = (at: number) => {
    const index = Math.round(((at - 2) / Math.max(1, width - 8)) * lastDay);
    const next = Math.min(lastDay, Math.max(0, index));
    if (next === touched) return;
    setTouched(next);
    void Haptics.selectionAsync();
  };
  const gesture = Gesture.Race(
    Gesture.Pan()
      .runOnJS(true)
      .activeOffsetX([-6, 6])
      .failOffsetY([-12, 12])
      .onStart((event) => touch(event.x))
      .onUpdate((event) => touch(event.x))
      .onFinalize(() => setTouched(null)),
    Gesture.LongPress()
      .runOnJS(true)
      .minDuration(120)
      .maxDistance(1000)
      .onStart((event) => touch(event.x))
      .onFinalize(() => setTouched(null)),
  );

  const month = periodName(period);
  const previous = lastPeriodName(period);
  const day = touched === null ? null : line[touched];
  const future = touched !== null && touched > now;
  const at = day
    ? future
      ? touched > end
        ? null
        : forecastAt(touched)
      : day.spentMinor
    : null;

  const nowX = x(now);
  const marks = [0, 7, 14, 21, 28].filter(
    (index) =>
      index <= lastDay &&
      index !== now &&
      Math.abs(x(index) - nowX) > LABEL_WIDTH * 0.85,
  );
  // A label sits on its line at the left, unless spending already runs there.
  const highest = Math.min(
    ...[...spent, ...before.map(([index, minor]) => [x(index), y(minor)])]
      .filter(([across = 0]) => across < LABEL_WIDTH * 1.6)
      .map(([, down = HEIGHT]) => down),
  );
  const left = (index: number) =>
    Math.min(Math.max(0, x(index) - LABEL_WIDTH / 2), width - LABEL_WIDTH);

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Spending so far"
      accessibilityValue={{
        text: day
          ? [
              longDay(day.date),
              at === null
                ? null
                : `${future ? "forecast" : month} ${money(at, currency)}`,
              day.lastMinor === null
                ? null
                : `${previous} ${money(day.lastMinor, currency)}`,
            ]
              .filter(Boolean)
              .join(", ")
          : `${money(spentNow, currency)} spent, forecast ${money(forecastMinor, currency)}`,
      }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const move = nativeEvent.actionName === "increment" ? 1 : -1;
        setTouched((current) =>
          Math.min(lastDay, Math.max(0, (current ?? now) + move)),
        );
      }}
    >
      <View style={styles.legend}>
        {day ? (
          <Text size="small" weight="bold">
            {shortDay(day.date)}
          </Text>
        ) : null}
        <Key
          color={future ? forecastColor : colors.primary}
          dashed={future}
          label={!day ? month : at === null ? "" : money(at, currency)}
          hidden={day !== null && day !== undefined && at === null}
        />
        {day ? null : <Key color={forecastColor} dashed label="Forecast" />}
        {before.length > 0 ? (
          <Key
            color={colors.before}
            label={
              !day
                ? previous
                : day.lastMinor === null
                  ? ""
                  : money(day.lastMinor, currency)
            }
            hidden={day !== null && day !== undefined && day.lastMinor === null}
          />
        ) : null}
      </View>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.plot}
          onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        >
          {width > 0 ? (
            <Svg width={width} height={HEIGHT + 8}>
              {[0, ...ticks].map((tick) => (
                <Line
                  key={tick}
                  x1={0}
                  x2={width}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke={colors.hairline}
                  strokeWidth={HAIRLINE}
                />
              ))}
              {spent.length > 0 ? (
                <Path
                  d={`${path(spent)}L${nowX} ${HEIGHT}L${x(0)} ${HEIGHT}Z`}
                  fill={colors.primary}
                  opacity={0.11}
                />
              ) : null}
              <Path
                d={path(before.map(([index, minor]) => [x(index), y(minor)]))}
                stroke={colors.before}
                strokeWidth={2}
                strokeLinejoin="round"
                fill="none"
              />
              {availableMinor === null ? null : (
                <Line
                  x1={0}
                  x2={width}
                  y1={y(availableMinor)}
                  y2={y(availableMinor)}
                  stroke={colors.ink}
                  strokeWidth={1.5}
                />
              )}
              {end > now ? (
                <Line
                  x1={nowX}
                  y1={y(spentNow)}
                  x2={x(end)}
                  y2={y(forecastMinor)}
                  stroke={forecastColor}
                  strokeWidth={2.5}
                  strokeDasharray="3 5"
                  strokeLinecap="round"
                />
              ) : null}
              <Path
                d={path(spent)}
                stroke={colors.primary}
                strokeWidth={3}
                strokeLinejoin="round"
                strokeLinecap="round"
                fill="none"
              />
              {touched === null ? null : (
                <Line
                  x1={x(touched)}
                  x2={x(touched)}
                  y1={0}
                  y2={HEIGHT}
                  stroke={colors.ink}
                  strokeWidth={1}
                />
              )}
              {touched !== null && day?.lastMinor != null ? (
                <Circle
                  cx={x(touched)}
                  cy={y(day.lastMinor)}
                  r={5}
                  fill={colors.before}
                  stroke={colors.ground}
                  strokeWidth={2}
                />
              ) : null}
              {touched === null || at !== null ? (
                <Circle
                  cx={touched === null ? nowX : x(touched)}
                  cy={y(at ?? spentNow)}
                  r={7}
                  fill={future ? forecastColor : colors.primary}
                  stroke={colors.ground}
                  strokeWidth={2}
                />
              ) : null}
            </Svg>
          ) : null}
          {availableMinor === null
            ? ticks
                .filter((tick) => y(tick) < highest)
                .map((tick) => (
                  <Scale key={tick} at={y(tick)} tone="muted">
                    {money(tick, currency)}
                  </Scale>
                ))
            : null}
          {availableMinor === null ? null : (
            <Scale
              at={y(availableMinor)}
              tone="ink"
              end={y(availableMinor) >= highest}
            >
              {`Budget ${money(availableMinor, currency)}`}
            </Scale>
          )}
        </View>
      </GestureDetector>
      {width > 0 ? (
        <View style={styles.axis}>
          {[...marks, now].map((index) => {
            const at = left(index);
            const edge =
              at === 0
                ? "left"
                : at === width - LABEL_WIDTH
                  ? "right"
                  : "center";
            return (
              <Text
                key={index}
                size="tiny"
                maxFontSizeMultiplier={1.2}
                numberOfLines={1}
                weight={index === now ? "bold" : "regular"}
                tone={index === now ? "ink" : "muted"}
                style={[styles.day, { left: at, textAlign: edge }]}
              >
                {index === now
                  ? "Today"
                  : shortDay(line[index]?.date ?? period.start)}
              </Text>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

function Scale({
  at,
  tone,
  end = false,
  children,
}: {
  at: number;
  tone: "ink" | "muted";
  end?: boolean;
  children: string;
}) {
  return (
    <Text
      size="tiny"
      weight={tone === "ink" ? "semibold" : "regular"}
      tone={tone}
      maxFontSizeMultiplier={1.2}
      style={[
        styles.scale,
        end ? styles.end : styles.start,
        { bottom: HEIGHT + 8 - at + 3 },
      ]}
    >
      {children}
    </Text>
  );
}

function Key({
  color,
  label,
  dashed = false,
  hidden = false,
}: {
  color: string;
  label: string;
  dashed?: boolean;
  hidden?: boolean;
}) {
  if (hidden) return null;
  return (
    <View style={styles.key}>
      <Svg width={18} height={4}>
        <Line
          x1={dashed ? 1 : 0}
          x2={18}
          y1={2}
          y2={2}
          stroke={color}
          strokeWidth={3}
          strokeDasharray={dashed ? "4 3" : undefined}
        />
      </Svg>
      <Text size="small">{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  legend: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 18,
    rowGap: 4,
    minHeight: 24,
  },
  key: { flexDirection: "row", alignItems: "center", gap: 8 },
  plot: { marginTop: 14, height: HEIGHT + 8 },
  scale: { position: "absolute" },
  start: { left: 0 },
  end: { right: 0 },
  axis: { height: 22 },
  day: { position: "absolute", top: 0, width: LABEL_WIDTH },
});
