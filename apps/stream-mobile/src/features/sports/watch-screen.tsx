import type { LiveSource, SportsWatch } from "@repo/schemas/stream/sports";
import { sportsNotice } from "@repo/schemas/stream/sports";
import { Image } from "expo-image";
import { router, Stack } from "expo-router";
import { VideoView } from "expo-video";
import { X } from "lucide-react-native";
import { useRef } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSportsWatch } from "@/api/stream";
import {
  type LiveOptions,
  PlayerChrome,
} from "@/features/player/player-chrome";
import { isApiError } from "@/lib/errors";
import { Button, colors, IconButton, spacing, Text } from "@/ui";
import { useLiveSession, useLiveStreams } from "./use-live-session";

const close = () => router.back();

export function SportsWatchScreen({ id }: { id: string }) {
  const watch = useSportsWatch(id);
  const { streams, selected, select, next } = useLiveStreams(watch.data);

  if (watch.data && selected) {
    return (
      <View style={styles.screen}>
        <Stack.Screen
          options={{
            orientation: "landscape",
            statusBarHidden: true,
            navigationBarHidden: true,
          }}
        />
        <LivePlayer
          key={selected.id}
          stream={selected}
          watch={watch.data}
          options={{ streams, selected: selected.id, onSelect: select }}
          next={next}
        />
      </View>
    );
  }
  return (
    <Waiting
      watch={watch.data}
      failure={
        watch.isError && !watch.data
          ? isApiError(watch.error, "event_not_found")
            ? "This is no longer in the schedule."
            : "We couldn't reach Stream. Check your internet connection and try again."
          : null
      }
      onRetry={() => void watch.refetch()}
    />
  );
}

function LivePlayer({
  stream,
  watch,
  options,
  next,
}: {
  stream: LiveSource;
  watch: SportsWatch;
  options: Omit<LiveOptions, "behind" | "onGoLive">;
  next: (() => void) | null;
}) {
  const view = useRef<VideoView>(null);
  const { player, controller, behind, reload, failed } = useLiveSession(
    stream,
    { title: watch.title, artwork: watch.poster },
    view,
    true,
  );
  return (
    <>
      <VideoView
        ref={view}
        player={player}
        style={StyleSheet.absoluteFill}
        nativeControls={false}
        contentFit="contain"
        allowsPictureInPicture
        startsPictureInPictureAutomatically
      />
      <PlayerChrome
        controller={controller}
        title={watch.title}
        subtitle={watch.subtitle}
        next={null}
        onNext={close}
        onClose={close}
        resumedAt={null}
        onStartOver={close}
        live={{ ...options, behind, onGoLive: reload }}
        notice={
          failed
            ? {
                title: "This stream isn't working",
                message: next
                  ? "There are others to try."
                  : "Try it again in a moment.",
              }
            : undefined
        }
        noticeAction={
          next
            ? { label: "Try the next stream", onPress: next }
            : { label: "Try again", onPress: reload }
        }
      />
    </>
  );
}

/** Before the start, after the end, or while there is no stream. */
function Waiting({
  watch,
  failure,
  onRetry,
}: {
  watch: SportsWatch | undefined;
  failure: string | null;
  onRetry: () => void;
}) {
  const insets = useSafeAreaInsets();
  const event = watch?.event ?? null;
  const sides = event?.home && event.away ? [event.home, event.away] : null;
  return (
    <View
      style={[
        styles.waiting,
        { paddingTop: insets.top + spacing.sm, paddingBottom: insets.bottom },
      ]}
    >
      <IconButton icon={X} label="Close" onPress={close} />
      <View style={styles.middle}>
        {failure ? (
          <>
            <Text variant="body" color="muted" style={styles.center}>
              {failure}
            </Text>
            <Button label="Try again" onPress={onRetry} />
          </>
        ) : !watch ? (
          <ActivityIndicator color={colors.muted} size="large" />
        ) : (
          <>
            <Text variant="body" color="muted" style={styles.center}>
              {watch.subtitle}
            </Text>
            {sides ? (
              sides.map((team, index) => (
                <View key={index} style={styles.side}>
                  {index === 1 ? (
                    <Text variant="title" color="muted">
                      {event?.home?.score != null && event.away?.score != null
                        ? `${event.home.score} – ${event.away.score}`
                        : "v"}
                    </Text>
                  ) : null}
                  {team.badge ? (
                    <Image
                      source={{ uri: team.badge }}
                      style={styles.badge}
                      contentFit="contain"
                    />
                  ) : null}
                  <Text variant="hero" style={styles.name}>
                    {team.name}
                  </Text>
                </View>
              ))
            ) : (
              <Text variant="hero" style={styles.name}>
                {watch.title}
              </Text>
            )}
            {event ? (
              <View style={styles.when}>
                <Text variant="headline">
                  {watch.dayLabel}, {event.time}
                </Text>
                {event.venue ? (
                  <Text variant="body" color="muted" style={styles.center}>
                    {event.venue}
                  </Text>
                ) : null}
              </View>
            ) : null}
            <Text variant="body" style={[styles.center, styles.message]}>
              {sportsNotice(watch)}
            </Text>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000000" },
  waiting: {
    flex: 1,
    backgroundColor: colors.ink,
    paddingHorizontal: spacing.lg,
  },
  middle: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.lg,
    paddingBottom: spacing.xxxl,
  },
  side: { alignItems: "center", gap: spacing.md },
  badge: { width: 72, height: 72 },
  when: { alignItems: "center", gap: spacing.xs },
  center: { textAlign: "center" },
  // The display face's line height cuts off a "g" on Android.
  name: { textAlign: "center", lineHeight: 52 },
  message: { maxWidth: 320 },
});
