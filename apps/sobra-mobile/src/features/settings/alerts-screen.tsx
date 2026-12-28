import type { SobraAlert } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { useAlerts, useReadAlerts } from "@/api/sobra";
import { moment } from "@/lib/dates";
import { alertError } from "@/lib/describe-error";
import {
  Empty,
  HAIRLINE,
  Loaded,
  PushedScreen,
  Text,
  TextAction,
  useColors,
} from "@/ui";

export function AlertsScreen() {
  const alerts = useAlerts();
  const read = useReadAlerts();
  const unread = alerts.data?.some((alert) => !alert.read);
  return (
    <PushedScreen
      title="Alerts"
      right={
        unread ? (
          <TextAction
            label="Mark all read"
            onPress={() => read.mutate(undefined, { onError: alertError })}
          />
        ) : null
      }
    >
      <Loaded query={alerts}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="No alerts" />
          ) : (
            list.map((alert) => (
              <Item
                key={alert.id}
                alert={alert}
                onPress={() => {
                  if (!alert.read) read.mutate([alert.id]);
                  router.push(alert.href);
                }}
              />
            ))
          )
        }
      </Loaded>
    </PushedScreen>
  );
}

function Item({ alert, onPress }: { alert: SobraAlert; onPress: () => void }) {
  const colors = useColors();
  const quiet = alert.read || alert.resolved;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        alert.read ? null : "New",
        alert.title,
        alert.body,
        moment(alert.createdAt),
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={onPress}
      style={({ pressed }) => [
        styles.item,
        { borderBottomColor: colors.hairline, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <View style={styles.main}>
        <Text
          weight={quiet ? "medium" : "bold"}
          tone={alert.resolved ? "muted" : "ink"}
        >
          {alert.title}
        </Text>
        <Text size="small" tone="muted">
          {alert.body}
        </Text>
      </View>
      <View style={styles.side}>
        <Text size="small" tone="muted">
          {moment(alert.createdAt)}
        </Text>
        {alert.read ? null : (
          <View style={[styles.dot, { backgroundColor: colors.over }]} />
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  item: {
    flexDirection: "row",
    gap: 16,
    paddingVertical: 13,
    borderBottomWidth: HAIRLINE,
  },
  main: { flex: 1, gap: 2 },
  side: { alignItems: "flex-end", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
