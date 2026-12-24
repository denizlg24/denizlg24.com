import type {
  EventTeam,
  SportsChannel,
  SportsEvent,
} from "@repo/schemas/stream/sports";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { router } from "expo-router";
import { Play } from "lucide-react-native";
import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { EDGE } from "@/features/browse/metrics";
import { colors, hairline, radius, spacing, Text } from "@/ui";

export function openSports(id: string) {
  router.push({ pathname: "/sports/[id]", params: { id } });
}

export const LiveTile = memo(function LiveTile({
  event,
  width,
}: {
  event: SportsEvent;
  width: number;
}) {
  const names =
    event.home && event.away
      ? [event.home.name, event.away.name]
      : [event.title];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${event.title}, live`}
      onPress={() => openSports(event.id)}
      style={({ pressed }) => [
        styles.tile,
        { width, height: (width * 9) / 16, opacity: pressed ? 0.75 : 1 },
      ]}
    >
      {event.poster ? (
        <>
          <Image
            source={{ uri: event.poster }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
          />
          <LinearGradient
            colors={["rgba(12,11,10,0.35)", "rgba(12,11,10,0.9)"]}
            style={StyleSheet.absoluteFill}
          />
        </>
      ) : null}
      <View style={styles.status}>
        <View style={styles.dot} />
        <Text variant="footnote" numberOfLines={1} style={styles.shrink}>
          {event.competition ?? event.sportLabel}
        </Text>
      </View>
      <View style={styles.tileFoot}>
        <View style={styles.names}>
          {names.map((name, index) => (
            <Text
              key={index}
              variant="heading"
              numberOfLines={names.length > 1 ? 1 : 2}
              style={styles.name}
            >
              {name}
            </Text>
          ))}
        </View>
        {event.onStream ? (
          <Play color={colors.paper} fill={colors.paper} size={22} />
        ) : null}
      </View>
    </Pressable>
  );
});

export const ChannelTile = memo(function ChannelTile({
  channel,
  width,
}: {
  channel: SportsChannel;
  width: number;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={channel.name}
      onPress={() => openSports(channel.id)}
      style={({ pressed }) => [
        styles.tile,
        styles.channel,
        { width, height: (width * 9) / 16, opacity: pressed ? 0.75 : 1 },
      ]}
    >
      {channel.logo ? (
        <Image
          source={{ uri: channel.logo }}
          style={styles.logo}
          contentFit="contain"
        />
      ) : (
        <Text variant="heading" numberOfLines={3} style={styles.channelName}>
          {channel.name}
        </Text>
      )}
    </Pressable>
  );
});

function Team({ team, badges }: { team: EventTeam; badges: boolean }) {
  return (
    <View style={styles.team}>
      {badges ? (
        <Image
          source={team.badge ? { uri: team.badge } : null}
          style={styles.badge}
          contentFit="contain"
        />
      ) : null}
      <Text variant="body" numberOfLines={1} style={styles.shrink}>
        {team.name}
      </Text>
      {team.score === null ? null : (
        <Text variant="callout" style={styles.score}>
          {team.score}
        </Text>
      )}
    </View>
  );
}

export const EventRow = memo(function EventRow({
  event,
}: {
  event: SportsEvent;
}) {
  const { home, away, state } = event;
  const badges = Boolean(home?.badge || away?.badge);
  const status =
    state === "finished"
      ? "Ended"
      : !event.onStream
        ? null
        : state === "live"
          ? "Watch"
          : "On Stream";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        event.title,
        state === "live" ? "live" : event.time,
        status,
      ]
        .filter(Boolean)
        .join(", ")}
      onPress={() => openSports(event.id)}
      style={({ pressed }) => [
        styles.row,
        { opacity: pressed ? 0.6 : state === "finished" ? 0.6 : 1 },
      ]}
    >
      <View style={styles.time}>
        {state === "live" ? (
          <Text variant="callout" style={{ color: colors.live }}>
            Live
          </Text>
        ) : (
          <Text variant="body">{event.time}</Text>
        )}
      </View>
      <View style={styles.teams}>
        {home && away ? (
          <>
            <Team team={home} badges={badges} />
            <Team team={away} badges={badges} />
          </>
        ) : (
          <Text variant="body" numberOfLines={2}>
            {event.title}
          </Text>
        )}
      </View>
      {status ? (
        <Text
          variant={status === "Watch" ? "callout" : "footnote"}
          color={status === "Watch" ? "amber" : "muted"}
        >
          {status}
        </Text>
      ) : null}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  tile: {
    justifyContent: "space-between",
    overflow: "hidden",
    padding: spacing.md,
    borderRadius: radius.poster,
    backgroundColor: colors.lifted,
  },
  channel: { alignItems: "center", justifyContent: "center" },
  channelName: { textAlign: "center", lineHeight: 24 },
  logo: { width: "80%", height: "80%" },
  status: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.live },
  tileFoot: { flexDirection: "row", alignItems: "flex-end", gap: spacing.sm },
  names: { flex: 1, minWidth: 0 },
  name: { lineHeight: 25 },
  row: {
    minHeight: 68,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    marginHorizontal: EDGE,
    paddingVertical: spacing.md,
    borderTopWidth: hairline,
    borderTopColor: colors.hairline,
  },
  time: { width: 46, alignSelf: "flex-start" },
  teams: { flex: 1, minWidth: 0, gap: spacing.xxs },
  team: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  badge: { width: 20, height: 20 },
  shrink: { flexShrink: 1 },
  score: { marginLeft: "auto" },
});
