import type { ReactNode } from "react";
import { Pressable, StyleSheet, Switch, View } from "react-native";
import { TextAction } from "./button";
import { Text } from "./text";
import { HAIRLINE, TARGET, type Tone, useColors } from "./theme";

interface RowProps {
  title: string;
  detail?: string | null;
  detailTone?: Tone;
  value?: string | null;
  valueTone?: Tone;
  valueDetail?: string | null;
  titleTone?: Tone;
  onPress?: () => void;
  /** Read out in place of the texts, when their order would confuse. */
  label?: string;
  children?: ReactNode;
  last?: boolean;
}

/** A line of a list: what it is on the left, how much on the right. */
export function Row({
  title,
  detail,
  detailTone = "muted",
  value,
  valueTone = "ink",
  valueDetail,
  titleTone = "ink",
  onPress,
  label,
  children,
  last = false,
}: RowProps) {
  const colors = useColors();
  const spoken =
    label ?? [title, value, valueDetail, detail].filter(Boolean).join(", ");
  return (
    <Pressable
      accessible
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={spoken}
      disabled={!onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.row,
        last
          ? null
          : { borderBottomColor: colors.hairline, borderBottomWidth: HAIRLINE },
        { opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <View style={styles.line}>
        <View style={styles.main}>
          <Text weight="semibold" tone={titleTone}>
            {title}
          </Text>
          {detail ? (
            <Text size="small" tone={detailTone} style={styles.detail}>
              {detail}
            </Text>
          ) : null}
        </View>
        {value ? (
          <View style={styles.side}>
            <Text weight="semibold" tone={valueTone} column style={styles.end}>
              {value}
            </Text>
            {valueDetail ? (
              <Text
                size="small"
                tone="muted"
                style={[styles.detail, styles.end]}
              >
                {valueDetail}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
      {children}
    </Pressable>
  );
}

export function SwitchRow({
  title,
  detail,
  value,
  onChange,
  disabled = false,
}: {
  title: string;
  detail?: string;
  value: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessible={false}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={[
        styles.row,
        styles.line,
        styles.middle,
        { borderBottomColor: colors.hairline, borderBottomWidth: HAIRLINE },
      ]}
    >
      <View style={styles.main}>
        <Text weight="medium">{title}</Text>
        {detail ? (
          <Text size="small" tone="muted" style={styles.detail}>
            {detail}
          </Text>
        ) : null}
      </View>
      <Switch
        accessibilityLabel={title}
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        trackColor={{ true: colors.primary, false: colors.before }}
        thumbColor="#ffffff"
        ios_backgroundColor={colors.before}
      />
    </Pressable>
  );
}

export function Heading({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onPress: () => void; hint?: string } | null;
}) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.heading,
        { borderBottomColor: colors.hairline, borderBottomWidth: HAIRLINE },
      ]}
    >
      <Text size="heading" accessibilityRole="header" style={styles.main}>
        {title}
      </Text>
      {action ? (
        <TextAction
          label={action.label}
          onPress={action.onPress}
          hint={action.hint}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: TARGET, paddingVertical: 12, justifyContent: "center" },
  line: { flexDirection: "row", gap: 16 },
  middle: { alignItems: "center" },
  main: { flex: 1 },
  side: { alignItems: "flex-end", maxWidth: "55%" },
  end: { textAlign: "right" },
  detail: { marginTop: 1 },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    marginTop: 26,
    minHeight: TARGET,
  },
});
