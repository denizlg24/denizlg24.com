import type { LiveSource, SportsWatch } from "@repo/schemas/stream/sports";
import { useEvent, useEventListener } from "expo";
import { useVideoPlayer, type VideoSource, type VideoView } from "expo-video";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useVideoController } from "@/features/player/use-video-controller";

const HLS = "application/vnd.apple.mpegurl";
/** Further behind the broadcast than this, there is a way back to it. */
const LIVE_LAG_S = 30;

/**
 * The streams of what is on, fixed once there are any: a later answer can
 * carry new links, and swapping one in would restart the picture.
 */
export function useLiveStreams(watch: SportsWatch | undefined) {
  const [streams, setStreams] = useState<LiveSource[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const offered = watch?.streams;
  useEffect(() => {
    if (!offered?.length) return;
    setStreams((current) => (current.length > 0 ? current : offered));
  }, [offered]);
  const index = Math.max(
    0,
    streams.findIndex((stream) => stream.id === selectedId),
  );
  const next =
    streams.length > 1 ? streams[(index + 1) % streams.length] : null;
  return {
    streams,
    selected: streams[index] ?? null,
    select: setSelectedId,
    next: next ? () => setSelectedId(next.id) : null,
  };
}

/** One broadcast through expo-video. Mount it with the stream's id as key. */
export function useLiveSession(
  stream: LiveSource,
  { title, artwork }: { title: string; artwork: string | null },
  view: RefObject<VideoView | null>,
  background: boolean,
) {
  const source: VideoSource = {
    uri: stream.url,
    // Links without an extension are HLS too, which the player can't guess.
    contentType: stream.mimeType === HLS ? "hls" : "auto",
    metadata: { title, artwork: artwork ?? undefined },
  };
  const player = useVideoPlayer(source, (created) => {
    created.timeUpdateEventInterval = 1;
    created.allowsExternalPlayback = background;
    created.staysActiveInBackground = background;
    created.showNowPlayingNotification = background;
    created.play();
  });
  const controller = useVideoController(player, view);
  const { status } = useEvent(player, "statusChange", {
    status: player.status,
  });

  // Not every stream says how far behind it is, so pauses are counted too.
  const [behind, setBehind] = useState(false);
  const paused = useRef({ since: null as number | null, total: 0 });
  useEventListener(player, "playingChange", ({ isPlaying }) => {
    const state = paused.current;
    if (!isPlaying) {
      state.since ??= Date.now();
    } else if (state.since !== null) {
      state.total += (Date.now() - state.since) / 1000;
      state.since = null;
    }
  });
  useEventListener(player, "timeUpdate", ({ currentOffsetFromLive }) => {
    const known = currentOffsetFromLive !== null && currentOffsetFromLive > 0;
    setBehind(
      (known ? currentOffsetFromLive : paused.current.total) > LIVE_LAG_S,
    );
  });

  const reload = () => {
    paused.current = { since: null, total: 0 };
    setBehind(false);
    // Loading a broadcast again always starts at what is on now.
    void player
      .replaceAsync(source)
      .then(() => player.play())
      .catch(() => undefined);
  };

  return { player, controller, behind, reload, failed: status === "error" };
}
