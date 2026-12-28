import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { describeError } from "@/lib/describe-error";
import { Button } from "./button";
import { Text } from "./text";
import { RADIUS, useColors } from "./theme";

/** One line, and the way out of it. */
export function Empty({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.state}>
      <Text size="lead">{title}</Text>
      {action ? (
        <Button
          label={action.label}
          onPress={action.onPress}
          style={styles.action}
        />
      ) : null}
    </View>
  );
}

export function Failed({
  error,
  onRetry,
}: {
  error: Error;
  onRetry: () => void;
}) {
  return (
    <View style={styles.state} accessibilityLiveRegion="polite">
      <Text size="lead">{describeError(error)}</Text>
      <Button
        label="Try again"
        kind="outline"
        onPress={onRetry}
        style={styles.action}
      />
    </View>
  );
}

const BARS = [0.55, 0.8, 0.4, 1, 1, 1] as const;

export function Loading() {
  const colors = useColors();
  return (
    <View
      accessible
      accessibilityLabel="Loading"
      accessibilityState={{ busy: true }}
      style={styles.loading}
    >
      {BARS.map((width, index) => (
        <View
          key={index}
          style={{
            height: index === 0 ? 64 : index > 2 ? 44 : 18,
            width: `${width * 100}%`,
            borderRadius: RADIUS,
            backgroundColor: colors.surface,
          }}
        />
      ))}
    </View>
  );
}

/** What was read last stays up when a later read fails; the tab bar says so. */
export function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T, Error>;
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return children(query.data);
  if (query.error) {
    return <Failed error={query.error} onRetry={() => void query.refetch()} />;
  }
  return <Loading />;
}

const styles = StyleSheet.create({
  state: { paddingVertical: 28, alignItems: "flex-start" },
  action: { marginTop: 16 },
  loading: { gap: 14, paddingTop: 20 },
});
