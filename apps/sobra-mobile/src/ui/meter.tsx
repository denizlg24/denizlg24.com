import { StyleSheet, View } from "react-native";
import { useColors } from "./theme";

const share = (value: number) =>
  `${Math.min(1, Math.max(0, value)) * 100}%` as const;

/** Spent out of a budget, with a mark where today falls in the month. */
export function Meter({
  spent,
  available,
  today,
}: {
  spent: number;
  available: number;
  /** 0 to 1 through the budget month. */
  today?: number;
}) {
  const colors = useColors();
  const over = spent > available;
  const used = available > 0 ? spent / available : spent > 0 ? 1 : 0;
  return (
    <View
      style={styles.meter}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <View style={[styles.track, { backgroundColor: colors.track }]}>
        <View
          style={[
            styles.fill,
            {
              width: share(used),
              backgroundColor: over ? colors.over : colors.primary,
            },
          ]}
        />
      </View>
      {today === undefined ? null : (
        <View
          style={[
            styles.today,
            {
              left: share(today),
              backgroundColor: colors.ink,
              borderColor: colors.ground,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  meter: { height: 16, justifyContent: "center", marginTop: 8 },
  track: { height: 8, borderRadius: 2, overflow: "hidden" },
  fill: { height: 8 },
  today: {
    position: "absolute",
    top: 0,
    width: 4,
    marginLeft: -2,
    height: 16,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
});
