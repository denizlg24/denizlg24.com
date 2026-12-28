import {
  ActivityIndicator,
  Pressable,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from "react-native";
import { Text } from "./text";
import { RADIUS, TARGET, useColors } from "./theme";

interface ButtonProps {
  label: string;
  onPress: () => void;
  kind?: "primary" | "outline" | "danger";
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function Button({
  label,
  onPress,
  kind = "primary",
  disabled = false,
  busy = false,
  style,
}: ButtonProps) {
  const colors = useColors();
  const filled = kind === "primary";
  const tone = filled ? "onPrimary" : kind === "danger" ? "over" : "ink";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        filled
          ? { backgroundColor: colors.primary, borderColor: colors.primary }
          : { borderColor: kind === "danger" ? colors.over : colors.before },
        { opacity: disabled ? 0.4 : pressed ? 0.7 : 1 },
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={colors[tone]} />
      ) : (
        <Text weight="bold" tone={tone} style={styles.label}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** An underlined word that does something. */
export function TextAction({
  label,
  onPress,
  tone = "ink",
  hint,
}: {
  label: string;
  onPress: () => void;
  tone?: "ink" | "over";
  /** Says what it acts on, when the word alone does not. */
  hint?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={hint ?? label}
      onPress={onPress}
      hitSlop={{ left: 8, right: 8 }}
      style={({ pressed }) => [styles.action, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Text weight="semibold" tone={tone} style={styles.underlined}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 54,
    borderWidth: 1,
    borderRadius: RADIUS,
    paddingHorizontal: 18,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { textAlign: "center" },
  action: { minHeight: TARGET, justifyContent: "center" },
  underlined: { textDecorationLine: "underline" },
});
