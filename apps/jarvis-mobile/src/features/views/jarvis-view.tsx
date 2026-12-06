import { spacing, Text } from "@repo/native-ui";
import type { JarvisView } from "@repo/schemas";
import { StyleSheet, View } from "react-native";
import { ViewBlock } from "./blocks";

/** A view Jarvis put on screen: title, subtitle, an optional meta line, then its blocks. */
export function JarvisViewContent({
  view,
  meta,
}: {
  view: JarvisView;
  /** Terse status under the title, e.g. "Pinned · 3 h ago". */
  meta?: string;
}) {
  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text variant="title2" accessibilityRole="header">
          {view.title}
        </Text>
        {view.subtitle ? (
          <Text variant="subheadline" tone="secondary">
            {view.subtitle}
          </Text>
        ) : null}
        {meta ? (
          <Text variant="caption1" tone="tertiary" figure>
            {meta}
          </Text>
        ) : null}
      </View>
      {view.blocks.map((block, index) => (
        <ViewBlock key={`${block.type}-${index}`} block={block} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.lg },
  header: { gap: spacing.xxs },
});
