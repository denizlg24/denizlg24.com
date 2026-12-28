import * as Haptics from "expo-haptics";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { money } from "@/lib/money";
import { Text, useColors } from "@/ui";
import type { Bucket } from "./buckets";
import type { Span } from "./filters";

const HEIGHT = 66;
const TIP = 76;

/** Spending by day. The whole strip takes the tap, since one bar is thin. */
export function Bars({
  buckets,
  picked,
  onPick,
  currency,
}: {
  buckets: Bucket[];
  picked: Span | null;
  onPick: (span: Span | null) => void;
  currency: string;
}) {
  const colors = useColors();
  const [width, setWidth] = useState(0);
  const most = Math.max(...buckets.map((bucket) => bucket.spentMinor), 0);
  const chosen = picked
    ? buckets.findIndex((bucket) => bucket.from === picked.from)
    : -1;
  const shown =
    chosen >= 0
      ? chosen
      : buckets.findIndex(({ spentMinor }) => spentMinor === most && most > 0);
  const slot = buckets.length > 0 ? width / buckets.length : 0;
  const every = Math.max(
    1,
    Math.ceil((buckets.length > 0 ? markWidth(buckets) : 0) / (slot || 1)),
  );
  const pick = (index: number) => {
    const bucket = buckets[index];
    if (!bucket) return;
    void Haptics.selectionAsync();
    onPick(index === chosen ? null : { from: bucket.from, to: bucket.to });
  };
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((event) =>
      pick(
        Math.min(buckets.length - 1, Math.max(0, Math.floor(event.x / slot))),
      ),
    );
  const tip = buckets[shown];
  const said = buckets[chosen];

  return (
    <GestureDetector gesture={tap}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Spending by day"
        accessibilityValue={{
          text: said
            ? `${said.name}, ${money(said.spentMinor, currency, true)}`
            : "All days",
        }}
        accessibilityActions={[
          { name: "increment" },
          { name: "decrement" },
          { name: "activate", label: "All days" },
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "activate") return onPick(null);
          const from = chosen === -1 ? buckets.length : chosen;
          pick(from + (nativeEvent.actionName === "increment" ? 1 : -1));
        }}
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      >
        {tip && width > 0 ? (
          <Text
            size="tiny"
            weight="semibold"
            numberOfLines={1}
            maxFontSizeMultiplier={1.2}
            style={[
              styles.tip,
              {
                left: Math.min(
                  Math.max(0, (shown + 0.5) * slot - TIP / 2),
                  width - TIP,
                ),
                top: HEIGHT - barHeight(tip.spentMinor, most) + 2,
              },
            ]}
          >
            {money(tip.spentMinor, currency, true)}
          </Text>
        ) : null}
        <View style={[styles.bars, { borderBottomColor: colors.before }]}>
          {buckets.map((bucket, index) => (
            <View
              key={bucket.from}
              style={[
                styles.bar,
                {
                  height: barHeight(bucket.spentMinor, most),
                  backgroundColor:
                    chosen === -1 || chosen === index
                      ? colors.primary
                      : colors.hairline,
                },
              ]}
            />
          ))}
        </View>
        <View style={styles.marks}>
          {width > 0
            ? buckets.map((bucket, index) =>
                index % every === 0 ? (
                  <Text
                    key={bucket.from}
                    size="tiny"
                    weight={index === chosen ? "bold" : "regular"}
                    tone={index === chosen ? "ink" : "muted"}
                    numberOfLines={1}
                    maxFontSizeMultiplier={1.1}
                    style={[
                      styles.mark,
                      {
                        width: slot * every,
                        left: Math.max(
                          0,
                          (index + 0.5) * slot - (slot * every) / 2,
                        ),
                        textAlign: index === 0 && every > 1 ? "left" : "center",
                      },
                    ]}
                  >
                    {bucket.mark}
                  </Text>
                ) : null,
              )
            : null}
        </View>
      </View>
    </GestureDetector>
  );
}

function barHeight(minor: number, most: number): number {
  return most > 0 && minor > 0 ? Math.max(2, (minor / most) * HEIGHT) : 0;
}

function markWidth(buckets: Bucket[]): number {
  return Math.max(...buckets.map(({ mark }) => mark.length)) * 7 + 5;
}

const styles = StyleSheet.create({
  bars: {
    height: HEIGHT + 20,
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: 1,
    gap: 2,
  },
  bar: { flex: 1, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  tip: { position: "absolute", width: TIP, textAlign: "center", zIndex: 1 },
  marks: { height: 24, marginTop: 5 },
  mark: { position: "absolute" },
});
