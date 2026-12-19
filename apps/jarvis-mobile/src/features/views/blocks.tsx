import {
  Button,
  colors,
  Hairline,
  hairline,
  haptics,
  radius,
  spacing,
  Text,
} from "@repo/native-ui";
import type { JarvisViewAction, JarvisViewBlock } from "@repo/schemas";
import { Image } from "expo-image";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { runViewAction } from "./actions";
import { ChartBlockView } from "./chart";
import { imageHost, isOwnerImage } from "./image-host";
import { sfSymbol } from "./symbols";
import { toneMark, toneText } from "./tones";

type Block<T extends JarvisViewBlock["type"]> = Extract<
  JarvisViewBlock,
  { type: T }
>;

function Tappable({
  action,
  label,
  children,
}: {
  action: JarvisViewAction | undefined;
  label: string;
  children: ReactNode;
}) {
  if (!action) return <>{children}</>;
  return (
    <Pressable
      accessibilityRole={"url" in action ? "link" : "button"}
      accessibilityLabel={label}
      onPress={() => {
        haptics.selection();
        runViewAction(action);
      }}
      style={({ pressed }) => pressed && styles.pressed}
    >
      {children}
    </Pressable>
  );
}

function Empty() {
  return (
    <Text variant="body" tone="tertiary" style={styles.empty}>
      —
    </Text>
  );
}

function Heading({ block }: { block: Block<"heading"> }) {
  return (
    <View style={styles.heading} accessibilityRole="header">
      <Text variant="footnote" tone="secondary" eyebrow numberOfLines={2}>
        {block.text}
      </Text>
      <View style={styles.rule} />
    </View>
  );
}

function Paragraph({ block }: { block: Block<"text"> }) {
  return (
    <Text variant="body" tone={block.tone ?? "primary"} selectable>
      {block.text}
    </Text>
  );
}

function Stats({ block }: { block: Block<"stats"> }) {
  const count = block.items.length;
  const perRow = count === 1 ? 1 : count === 2 || count === 4 ? 2 : 3;
  return (
    <View style={styles.stats}>
      {block.items.map((item, index) => (
        <View
          key={`${item.label}-${index}`}
          style={[styles.stat, { width: `${100 / perRow}%` }]}
        >
          <Text variant="caption2" tone="secondary" eyebrow numberOfLines={1}>
            {item.label}
          </Text>
          <Text
            variant={perRow === 3 ? "title3" : "title2"}
            figure
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.6}
            style={item.tone ? { color: toneText(item.tone) } : undefined}
          >
            {item.value}
          </Text>
          {item.delta ? (
            <Text
              variant="caption1"
              figure
              numberOfLines={1}
              style={{
                color: item.tone ? toneText(item.tone) : colors.secondaryLabel,
              }}
            >
              {item.delta}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function List({ block }: { block: Block<"list"> }) {
  if (block.items.length === 0) return <Empty />;
  return (
    <View>
      {block.items.map((item, index) => {
        const symbol = sfSymbol(item.symbol);
        return (
          <View key={`${item.title}-${index}`}>
            <Tappable action={item.action} label={item.title}>
              <View style={styles.listRow}>
                {symbol ? (
                  <SymbolView
                    name={symbol}
                    size={17}
                    tintColor={toneMark(item.tone)}
                    style={styles.listSymbol}
                  />
                ) : item.tone && item.tone !== "neutral" ? (
                  <View
                    style={[
                      styles.dot,
                      { backgroundColor: toneMark(item.tone) },
                    ]}
                  />
                ) : null}
                <View style={styles.flex}>
                  <Text variant="body" numberOfLines={2}>
                    {item.title}
                  </Text>
                  {item.subtitle ? (
                    <Text variant="footnote" tone="secondary" numberOfLines={3}>
                      {item.subtitle}
                    </Text>
                  ) : null}
                </View>
                {item.trailing ? (
                  <Text
                    variant="callout"
                    weight="medium"
                    figure
                    numberOfLines={1}
                    style={[
                      styles.trailing,
                      item.tone ? { color: toneText(item.tone) } : null,
                    ]}
                  >
                    {item.trailing}
                  </Text>
                ) : null}
                {item.action ? (
                  <SymbolView
                    name={
                      "url" in item.action ? "arrow.up.right" : "chevron.right"
                    }
                    size={11}
                    weight="semibold"
                    tintColor={colors.tertiaryLabel}
                  />
                ) : null}
              </View>
            </Tappable>
            {index < block.items.length - 1 ? <Hairline /> : null}
          </View>
        );
      })}
    </View>
  );
}

const MIN_COLUMN = 88;

function Table({ block }: { block: Block<"table"> }) {
  const { width } = useWindowDimensions();
  const columns = block.columns;
  const available = width - spacing.lg * 2;
  const columnWidth = Math.max(MIN_COLUMN, available / columns.length);
  const overflows = columnWidth * columns.length > available + 1;
  const align = (index: number) =>
    block.align?.[index] === "right" ? "right" : "left";

  const cells = (values: readonly string[], header: boolean) =>
    columns.map((_, index) => (
      <Text
        key={index}
        variant={header ? "caption2" : "subheadline"}
        tone={header ? "secondary" : "primary"}
        eyebrow={header}
        figure={!header}
        align={align(index)}
        numberOfLines={header ? 1 : 3}
        style={[styles.cell, overflows ? { width: columnWidth } : styles.flex]}
      >
        {values[index] ?? ""}
      </Text>
    ));

  const table = (
    <View style={overflows ? { width: columnWidth * columns.length } : null}>
      <View style={styles.tableRow}>{cells(columns, true)}</View>
      <Hairline />
      {block.rows.length === 0 ? <Empty /> : null}
      {block.rows.map((row, index) => (
        <View key={index}>
          <View style={styles.tableRow}>{cells(row, false)}</View>
          {index < block.rows.length - 1 ? <Hairline /> : null}
        </View>
      ))}
    </View>
  );

  if (!overflows) return table;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.bleed}
      contentContainerStyle={styles.bleedContent}
    >
      {table}
    </ScrollView>
  );
}

function Progress({ block }: { block: Block<"progress"> }) {
  return (
    <View style={styles.progress}>
      {block.items.map((item, index) => {
        const ratio =
          Number.isFinite(item.value) && item.max > 0
            ? Math.min(1, Math.max(0, item.value / item.max))
            : 0;
        return (
          <View
            key={`${item.label}-${index}`}
            style={styles.progressItem}
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={item.label}
            accessibilityValue={{
              min: 0,
              max: 100,
              now: Math.round(ratio * 100),
            }}
          >
            <View style={styles.progressLabels}>
              <Text variant="subheadline" numberOfLines={1} style={styles.flex}>
                {item.label}
              </Text>
              <Text
                variant="footnote"
                tone="secondary"
                figure
                numberOfLines={1}
              >
                {item.caption ?? `${Math.round(ratio * 100)}%`}
              </Text>
            </View>
            <View style={styles.track}>
              <View
                style={[
                  styles.fill,
                  {
                    width: `${ratio * 100}%`,
                    backgroundColor:
                      item.tone && item.tone !== "neutral"
                        ? toneMark(item.tone)
                        : colors.tint,
                  },
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Timeline({ block }: { block: Block<"timeline"> }) {
  if (block.items.length === 0) return <Empty />;
  return (
    <View>
      {block.items.map((item, index) => (
        <Tappable
          key={`${item.time}-${item.title}-${index}`}
          action={item.action}
          label={`${item.time} ${item.title}`}
        >
          <View style={styles.timelineRow}>
            <Text
              variant="footnote"
              tone="secondary"
              figure
              numberOfLines={2}
              style={styles.time}
            >
              {item.time}
            </Text>
            <View style={styles.rail}>
              <View
                style={[
                  styles.railDot,
                  { backgroundColor: toneMark(item.tone) },
                ]}
              />
              {index < block.items.length - 1 ? (
                <View style={styles.railLine} />
              ) : null}
            </View>
            <View style={[styles.flex, styles.timelineBody]}>
              <Text variant="body" numberOfLines={2}>
                {item.title}
              </Text>
              {item.subtitle ? (
                <Text variant="footnote" tone="secondary" numberOfLines={3}>
                  {item.subtitle}
                </Text>
              ) : null}
            </View>
          </View>
        </Tappable>
      ))}
    </View>
  );
}

function Picture({ block }: { block: Block<"image"> }) {
  const aspect =
    block.aspect && Number.isFinite(block.aspect) ? block.aspect : 16 / 9;
  const [tapped, setTapped] = useState(false);
  if (!tapped && !isOwnerImage(block.url)) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Load image from ${imageHost(block.url) ?? "unknown host"}`}
        onPress={() => setTapped(true)}
        style={styles.image}
      >
        <Text variant="footnote" tone="secondary">
          {imageHost(block.url) ?? "unknown host"}
          {block.caption ? ` · ${block.caption}` : ""}
        </Text>
      </Pressable>
    );
  }
  return (
    <View style={styles.image}>
      <Image
        source={{ uri: block.url }}
        style={[styles.imageFrame, { aspectRatio: aspect }]}
        contentFit="cover"
        transition={150}
        accessibilityLabel={block.caption}
      />
      {block.caption ? (
        <Text variant="footnote" tone="secondary">
          {block.caption}
        </Text>
      ) : null}
    </View>
  );
}

function Actions({ block }: { block: Block<"actions"> }) {
  return (
    <View style={styles.actions}>
      {block.items.map((item, index) => (
        <Button
          key={`${item.label}-${index}`}
          label={item.label}
          symbol={sfSymbol(item.symbol)}
          variant="tinted"
          size="small"
          onPress={() => {
            haptics.selection();
            runViewAction(item.action);
          }}
        />
      ))}
    </View>
  );
}

export function ViewBlock({ block }: { block: JarvisViewBlock }) {
  switch (block.type) {
    case "heading":
      return <Heading block={block} />;
    case "text":
      return <Paragraph block={block} />;
    case "stats":
      return <Stats block={block} />;
    case "list":
      return <List block={block} />;
    case "table":
      return <Table block={block} />;
    case "chart":
      return <ChartBlockView block={block} />;
    case "progress":
      return <Progress block={block} />;
    case "timeline":
      return <Timeline block={block} />;
    case "image":
      return <Picture block={block} />;
    case "actions":
      return <Actions block={block} />;
    case "divider":
      return <Hairline />;
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.55 },
  empty: { paddingVertical: spacing.sm },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  rule: { flex: 1, height: hairline, backgroundColor: colors.separator },
  stats: { flexDirection: "row", flexWrap: "wrap", rowGap: spacing.lg },
  stat: { gap: spacing.xxs, paddingRight: spacing.md },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 48,
    paddingVertical: spacing.sm,
  },
  listSymbol: { width: 22, height: 22 },
  dot: { width: 7, height: 7, borderRadius: radius.pill, marginHorizontal: 2 },
  trailing: { maxWidth: "40%" },
  tableRow: { flexDirection: "row", alignItems: "flex-start" },
  cell: { paddingVertical: spacing.sm, paddingRight: spacing.sm },
  bleed: { marginHorizontal: -spacing.lg },
  bleedContent: { paddingHorizontal: spacing.lg },
  progress: { gap: spacing.md },
  progressItem: { gap: spacing.xs },
  progressLabels: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: spacing.sm,
  },
  track: {
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.tertiaryFill,
    overflow: "hidden",
  },
  fill: { height: 4, borderRadius: radius.pill },
  timelineRow: { flexDirection: "row", gap: spacing.sm },
  time: { width: 60, paddingTop: 2 },
  rail: { width: 9, alignItems: "center" },
  railDot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
    marginTop: 8,
  },
  railLine: {
    flex: 1,
    width: hairline,
    backgroundColor: colors.separator,
    marginTop: spacing.xxs,
  },
  timelineBody: { paddingBottom: spacing.md, gap: 2 },
  image: { gap: spacing.xs },
  imageFrame: {
    width: "100%",
    borderRadius: radius.sm,
    backgroundColor: colors.tertiaryFill,
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
});
