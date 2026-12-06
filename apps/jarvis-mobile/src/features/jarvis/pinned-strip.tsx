import {
  colors,
  hairline,
  haptics,
  Notice,
  Section,
  spacing,
  Text,
} from "@repo/native-ui";
import type { JarvisPinnedView } from "@repo/schemas";
import {
  ActionSheetIOS,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { ago } from "@/lib/format";
import { useNow } from "@/lib/use-now";

export interface PinnedStripProps {
  views: JarvisPinnedView[] | undefined;
  error: Error | null;
  /** Ids being re-composed on the server right now. */
  refreshing: ReadonlySet<string>;
  onOpen: (pinned: JarvisPinnedView) => void;
  onRefresh: (pinned: JarvisPinnedView) => void;
  onUnpin: (pinned: JarvisPinnedView) => void;
  onMove: (pinned: JarvisPinnedView, by: -1 | 1) => void;
}

/** Pinned view titles on the idle home; tap opens, long-press manages. */
export function PinnedStrip({
  views,
  error,
  refreshing,
  onOpen,
  onRefresh,
  onUnpin,
  onMove,
}: PinnedStripProps) {
  const now = useNow(true, 60_000).getTime();

  if (!views) {
    return error ? (
      <Section title="Pinned" style={styles.section}>
        <Notice message={error.message} />
      </Section>
    ) : null;
  }
  if (views.length === 0) return null;

  const manage = (pinned: JarvisPinnedView, index: number) => {
    haptics.selection();
    const options: { label: string; run: () => void }[] = [
      { label: "Refresh", run: () => onRefresh(pinned) },
    ];
    if (index > 0) {
      options.push({ label: "Move left", run: () => onMove(pinned, -1) });
    }
    if (index < views.length - 1) {
      options.push({ label: "Move right", run: () => onMove(pinned, 1) });
    }
    options.push({ label: "Unpin", run: () => onUnpin(pinned) });
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: pinned.view.title,
        options: [...options.map((option) => option.label), "Cancel"],
        destructiveButtonIndex: options.length - 1,
        cancelButtonIndex: options.length,
      },
      (picked) => options[picked]?.run(),
    );
  };

  return (
    <Section title="Pinned" style={styles.section}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.bleed}
        contentContainerStyle={styles.row}
      >
        {views.map((pinned, index) => {
          const busy = refreshing.has(pinned.id);
          const age = busy ? "Refreshing" : ago(pinned.composedAt, now);
          return (
            <View key={pinned.id} style={styles.itemWrap}>
              {index > 0 ? <View style={styles.divider} /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${pinned.view.title}, ${age}`}
                accessibilityHint="Long press to manage"
                onPress={() => {
                  haptics.selection();
                  onOpen(pinned);
                }}
                onLongPress={() => manage(pinned, index)}
                style={({ pressed }) => [
                  styles.item,
                  pressed && styles.pressed,
                ]}
              >
                <Text variant="subheadline" weight="semibold" numberOfLines={1}>
                  {pinned.view.title}
                </Text>
                <Text
                  variant="caption2"
                  tone="tertiary"
                  figure
                  numberOfLines={1}
                >
                  {age}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </Section>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: spacing.xs },
  bleed: { marginHorizontal: -spacing.lg },
  row: { paddingHorizontal: spacing.lg, alignItems: "stretch" },
  itemWrap: { flexDirection: "row", alignItems: "stretch" },
  item: {
    maxWidth: 180,
    gap: 2,
    paddingVertical: spacing.sm,
    paddingRight: spacing.lg,
  },
  divider: {
    width: hairline,
    backgroundColor: colors.separator,
    marginVertical: spacing.sm,
    marginRight: spacing.lg,
  },
  pressed: { opacity: 0.55 },
});
