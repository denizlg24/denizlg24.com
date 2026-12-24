import {
  type LiveSource,
  type SportsWatch,
  sportsNotice,
} from "@repo/schemas/stream/sports";
import { router } from "expo-router";
import { VideoView } from "expo-video";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSportsWatch } from "@/api/stream";
import { UNAVAILABLE } from "@/features/player/controller";
import {
  useLiveSession,
  useLiveStreams,
} from "@/features/sports/use-live-session";
import { isApiError } from "@/lib/errors";
import { TvSubtitleMenu } from "./subtitle-menu";
import { type TvAction, TvPlayerChrome, type TvTransport } from "./tv-chrome";

const close = () => router.back();
const noop = () => undefined;

const IDLE: TvTransport = {
  ready: false,
  playing: false,
  buffering: true,
  position: 0,
  duration: 0,
  toggle: UNAVAILABLE.toggle,
  play: noop,
  pause: noop,
  seekTo: UNAVAILABLE.seekTo,
};

const FIXED = {
  ended: false,
  next: null,
  onNext: noop,
  onClose: close,
  resumedAt: null,
  onStartOver: noop,
  live: true,
} as const;

function waitingFor(watch: SportsWatch) {
  const { event, dayLabel } = watch;
  return {
    title: watch.title,
    message: [
      event && event.state !== "finished"
        ? `${dayLabel}, ${event.time}${event.venue ? `, ${event.venue}` : ""}.`
        : null,
      sportsNotice(watch),
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export function TvSportsWatchScreen({ id }: { id: string }) {
  const watch = useSportsWatch(id);
  const live = useLiveStreams(watch.data);
  const { selected } = live;

  return (
    <View style={styles.screen}>
      {watch.data && selected ? (
        <TvLivePlayer
          key={selected.id}
          watch={watch.data}
          stream={selected}
          streams={live.streams}
          onSelect={live.select}
          onNextStream={live.next}
        />
      ) : (
        <TvPlayerChrome
          {...FIXED}
          transport={IDLE}
          title={watch.data?.title ?? ""}
          notice={
            watch.data
              ? waitingFor(watch.data)
              : watch.isError
                ? isApiError(watch.error, "event_not_found")
                  ? {
                      title: "Not in the schedule",
                      message: "This is no longer in the schedule.",
                    }
                  : {
                      title: "We couldn't reach Stream",
                      message:
                        "Check that the TV is connected to the internet, then try again in a moment.",
                    }
                : null
          }
        />
      )}
    </View>
  );
}

function TvLivePlayer({
  watch,
  stream,
  streams,
  onSelect,
  onNextStream,
}: {
  watch: SportsWatch;
  stream: LiveSource;
  streams: LiveSource[];
  onSelect: (id: string) => void;
  onNextStream: (() => void) | null;
}) {
  const view = useRef<VideoView>(null);
  const [menu, setMenu] = useState(false);
  const closeMenu = useCallback(() => setMenu(false), []);
  const { player, controller, behind, reload, failed } = useLiveSession(
    stream,
    { title: watch.title, artwork: watch.poster },
    view,
    false,
  );
  const transport: TvTransport = {
    ready: !controller.buffering && !failed,
    playing: controller.playing,
    buffering: controller.buffering,
    position: 0,
    duration: 0,
    toggle: controller.toggle,
    play: () => player.play(),
    pause: () => player.pause(),
    seekTo: noop,
    hasMediaSession: true,
  };
  const actions: TvAction[] = [
    ...(behind ? [{ label: "Go live", onPress: reload }] : []),
    ...(streams.length > 1
      ? [{ label: "Streams", onPress: () => setMenu(true) }]
      : []),
  ];

  return (
    <>
      <VideoView
        ref={view}
        player={player}
        style={StyleSheet.absoluteFill}
        nativeControls={false}
        contentFit="contain"
        focusable={false}
      />
      <TvPlayerChrome
        {...FIXED}
        transport={transport}
        title={watch.title}
        subtitle={watch.subtitle}
        actions={actions}
        inactive={menu}
        notice={
          failed
            ? {
                title: "This stream isn't working",
                message: onNextStream
                  ? "There are others to try."
                  : "Try it again in a moment.",
              }
            : null
        }
        noticeAction={
          onNextStream
            ? { label: "Try the next stream", onPress: onNextStream }
            : { label: "Try again", onPress: reload }
        }
      />
      {menu ? (
        <TvSubtitleMenu
          heading="Streams"
          options={streams.map((option) => ({
            key: option.id,
            label: option.label,
            selected: option.id === stream.id,
            onPress: () => {
              setMenu(false);
              onSelect(option.id);
            },
          }))}
          onClose={closeMenu}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000000" },
});
