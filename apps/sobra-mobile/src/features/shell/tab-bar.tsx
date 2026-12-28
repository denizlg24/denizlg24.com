import type { Tabs } from "expo-router/js-tabs";
import type { ComponentProps } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { reachable } from "@/lib/api";
import { useStore } from "@/lib/store";
import { GUTTER, HAIRLINE, TARGET, Text, useColors } from "@/ui";

type TabBarProps = Parameters<
  NonNullable<ComponentProps<typeof Tabs>["tabBar"]>
>[0];

export function TabBar({ state, descriptors, navigation }: TabBarProps) {
  const colors = useColors();
  const { bottom } = useSafeAreaInsets();
  const online = useStore(reachable);
  return (
    <View
      style={{
        backgroundColor: colors.ground,
        borderTopColor: colors.hairline,
        borderTopWidth: HAIRLINE,
        paddingBottom: bottom,
      }}
    >
      {online ? null : (
        <View
          accessibilityLiveRegion="polite"
          style={[styles.offline, { backgroundColor: colors.surface }]}
        >
          <Text size="small" weight="medium">
            No connection
          </Text>
        </View>
      )}
      <View style={styles.bar} accessibilityRole="tablist">
        {state.routes.map((route, index) => {
          const active = state.index === index;
          const label = descriptors[route.key]?.options.title ?? route.name;
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected: active }}
              accessibilityShowsLargeContentViewer
              accessibilityLargeContentTitle={label}
              onPress={() => {
                const event = navigation.emit({
                  type: "tabPress",
                  target: route.key,
                  canPreventDefault: true,
                });
                if (!active && !event.defaultPrevented) {
                  navigation.navigate(route.name, route.params);
                }
              }}
              style={styles.tab}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.05}
                weight={active ? "bold" : "regular"}
                tone={active ? "ink" : "muted"}
                style={styles.label}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", paddingHorizontal: GUTTER - 14 },
  tab: {
    flexGrow: 1,
    minHeight: TARGET + 6,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 2,
  },
  label: { fontSize: 15, lineHeight: 20 },
  offline: { alignItems: "center", paddingVertical: 5 },
});
