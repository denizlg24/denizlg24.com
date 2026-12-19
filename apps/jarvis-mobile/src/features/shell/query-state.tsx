import { Notice, spacing, Text } from "@repo/native-ui";
import { ActivityIndicator, StyleSheet } from "react-native";

/** The three states every query-backed surface has before its data. */
export function QueryState({
  error,
  loading,
}: {
  error: Error | null;
  loading: boolean;
}) {
  if (error) return <Notice message={error.message} />;
  if (loading) return <ActivityIndicator style={styles.pad} />;
  return null;
}

export function Dash() {
  return (
    <Text tone="tertiary" align="center" style={styles.pad}>
      —
    </Text>
  );
}

const styles = StyleSheet.create({
  pad: { paddingVertical: spacing.xxl },
});
