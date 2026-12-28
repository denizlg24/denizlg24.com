import type { SobraBudgetStatus } from "@repo/schemas/sobra";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { periodMonth, shortMonth } from "@/lib/dates";
import { money } from "@/lib/money";
import { Text, useColors } from "@/ui";

const HEIGHT = 170;
const LABEL = 20;

export function SixMonths({
  budget,
  currency,
}: {
  budget: SobraBudgetStatus;
  currency: string;
}) {
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const { months, limitMinor, forecastMinor, availableMinor } = budget;
  const top = Math.max(
    limitMinor,
    forecastMinor,
    ...months.map(({ spentMinor }) => spentMinor),
    1,
  );
  const tall = (minor: number) => (Math.max(0, minor) / top) * (HEIGHT - LABEL);
  const wide = Math.round((width / months.length) * 0.72);
  const over = forecastMinor > availableMinor;
  const forecastColor = over ? colors.over : colors.primary;
  return (
    <View
      accessible
      accessibilityLabel={`Six months. ${months
        .map(
          (month) =>
            `${shortMonth(periodMonth(month))} ${money(month.spentMinor, currency)}`,
        )
        .join(", ")}. Forecast ${money(forecastMinor, currency)}`}
    >
      <View
        style={[styles.plot, { borderBottomColor: colors.before }]}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {months.map((month, index) => {
          const now = index === months.length - 1;
          const rest = now
            ? Math.max(0, tall(forecastMinor) - tall(month.spentMinor))
            : 0;
          const ahead = now && rest > 6;
          return (
            <View key={month.start} style={styles.column}>
              <Text
                size="small"
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                weight={now ? "bold" : "regular"}
                tone={now ? (over ? "over" : "ink") : "muted"}
                style={[styles.amount, { backgroundColor: colors.ground }]}
              >
                {money(ahead ? forecastMinor : month.spentMinor, currency)}
              </Text>
              {ahead ? (
                <Svg width={wide} height={rest}>
                  <Path
                    d={`M1 ${rest}V5a4 4 0 0 1 4-4H${wide - 5}a4 4 0 0 1 4 4V${rest}`}
                    stroke={forecastColor}
                    strokeWidth={2}
                    strokeDasharray="5 3"
                    fill="none"
                  />
                </Svg>
              ) : null}
              <View
                style={{
                  width: wide,
                  height: tall(month.spentMinor),
                  borderTopLeftRadius: ahead ? 0 : 4,
                  borderTopRightRadius: ahead ? 0 : 4,
                  backgroundColor: now ? colors.primary : colors.before,
                }}
              />
            </View>
          );
        })}
        <View
          style={[
            styles.limit,
            { bottom: tall(limitMinor), backgroundColor: colors.ink },
          ]}
        />
      </View>
      <View style={styles.names}>
        {months.map((month, index) => (
          <Text
            key={month.start}
            size="small"
            tone={index === months.length - 1 ? "ink" : "muted"}
            weight={index === months.length - 1 ? "bold" : "regular"}
            maxFontSizeMultiplier={1.15}
            style={styles.name}
          >
            {shortMonth(periodMonth(month))}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  plot: {
    height: HEIGHT,
    flexDirection: "row",
    borderBottomWidth: 1,
    marginTop: 14,
  },
  limit: { position: "absolute", left: 0, right: 0, height: 1 },
  column: { flex: 1, justifyContent: "flex-end", alignItems: "center" },
  amount: {
    paddingHorizontal: 3,
    marginBottom: 3,
    lineHeight: 17,
    zIndex: 1,
  },
  names: { flexDirection: "row", marginTop: 7 },
  name: { flex: 1, textAlign: "center" },
});
