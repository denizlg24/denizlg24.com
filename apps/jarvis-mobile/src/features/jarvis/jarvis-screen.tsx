import {
  colors,
  Hairline,
  HeaderButton,
  haptics,
  Notice,
  PageHeader,
  radius,
  spacing,
  Text,
} from "@repo/native-ui";
import {
  getToolLabel,
  type JarvisPinnedView,
  type JarvisView,
} from "@repo/schemas";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import {
  type ColorValue,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Animated, {
  FadeIn,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  pinJarvisView,
  usePinnedViews,
  useRefreshPinnedView,
  useReorderViews,
  useUnpinView,
} from "@/api/jarvis-views";
import { JarvisViewContent } from "@/features/views/jarvis-view";
import { ago } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { PinnedStrip } from "./pinned-strip";
import {
  newJarvisConversation,
  setJarvisMuted,
  showJarvisView,
  toggleJarvis,
  useJarvis,
  useJarvisLevels,
} from "./session";
import type { JarvisActivity, TranscriptTurn } from "./transcript";

const ORB = 132;
const DOT = 14;

function activityLabel(activity: JarvisActivity, status: string): string {
  if (status === "starting") return "Connecting";
  if (status !== "live") return status === "error" ? "Offline" : "—";
  switch (activity.kind) {
    case "idle":
    case "listening":
      return "Listening";
    case "hearing":
      return "Hearing";
    case "thinking":
      return "Thinking";
    case "speaking":
      return "Speaking";
    case "tool":
      return getToolLabel(activity.name.replace(/^denizlg24__/, ""));
  }
}

function orbColor(activity: JarvisActivity, status: string): ColorValue {
  if (status !== "live") return colors.fill;
  switch (activity.kind) {
    case "hearing":
      return colors.working;
    case "speaking":
      return colors.tint;
    case "tool":
    case "thinking":
      return colors.info;
    default:
      return colors.accent;
  }
}

/** The voice level as a spring-driven scale; flat when Reduce Motion is on. */
function useLevelScale(gain: number) {
  const levels = useJarvisLevels();
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);

  useEffect(() => {
    const level = reduced ? 0 : Math.max(levels.input, levels.output);
    scale.value = withSpring(1 + Math.min(level, 1) * gain, {
      damping: 14,
      stiffness: 180,
    });
  }, [levels, scale, reduced, gain]);

  return useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
}

function Orb({ compact = false }: { compact?: boolean }) {
  const { status, transcript } = useJarvis();
  const core = useLevelScale(compact ? 0.5 : 0.35);
  const halo = useLevelScale(compact ? 0.9 : 0.6);
  const size = compact ? DOT : ORB;
  const color = orbColor(transcript.activity, status);
  const live = status === "live";

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={live ? "End" : "Talk"}
      onPress={() => {
        haptics.impact();
        toggleJarvis();
      }}
      hitSlop={compact ? 12 : 0}
      style={compact ? styles.dotWrap : styles.orbWrap}
    >
      {live ? (
        <Animated.View
          style={[
            styles.halo,
            {
              width: size * 1.35,
              height: size * 1.35,
              borderRadius: size,
              borderColor: color,
            },
            halo,
          ]}
        />
      ) : null}
      <Animated.View
        style={[
          { width: size, height: size, borderRadius: size / 2 },
          { backgroundColor: color },
          core,
        ]}
      />
    </Pressable>
  );
}

function Turn({ turn }: { turn: TranscriptTurn }) {
  return (
    <View style={styles.turn}>
      <Text variant="caption1" tone="tertiary">
        {turn.role === "user" ? "You" : "Jarvis"}
      </Text>
      <Text
        variant="body"
        tone={turn.role === "user" ? "secondary" : "primary"}
        style={turn.partial ? styles.partial : undefined}
      >
        {turn.text || "…"}
      </Text>
    </View>
  );
}

function usePinned() {
  const pinned = usePinnedViews();
  const refresh = useRefreshPinnedView();
  const unpin = useUnpinView();
  const reorder = useReorderViews();
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const { view } = useJarvis();
  const onScreen = useRef<JarvisView | null>(view);
  onScreen.current = view;

  const fail = (cause: unknown) =>
    setError(cause instanceof Error ? cause.message : String(cause));

  const refreshOne = (item: JarvisPinnedView) => {
    setRefreshing((current) => new Set(current).add(item.id));
    refresh
      .mutateAsync(item.id)
      .then((next) => {
        if (onScreen.current?.request === item.view.request) {
          showJarvisView(next.view);
        }
      })
      .catch(fail)
      .finally(() =>
        setRefreshing((current) => {
          const rest = new Set(current);
          rest.delete(item.id);
          return rest;
        }),
      );
  };

  const move = (item: JarvisPinnedView, by: -1 | 1) => {
    const ids = (pinned.data ?? []).map((entry) => entry.id);
    const from = ids.indexOf(item.id);
    const to = from + by;
    if (from === -1 || to < 0 || to >= ids.length) return;
    const [moved] = ids.splice(from, 1);
    if (!moved) return;
    ids.splice(to, 0, moved);
    reorder.mutate(ids, { onError: fail });
  };

  return {
    views: pinned.data,
    queryError: pinned.error,
    refreshing,
    error,
    clearError: () => setError(null),
    fail,
    open: (item: JarvisPinnedView) => {
      setError(null);
      showJarvisView(item.view);
      refreshOne(item);
    },
    refreshOne,
    unpin: (item: JarvisPinnedView) => {
      haptics.warning();
      unpin.mutate(item.id, { onError: fail });
    },
    move,
  };
}

function ViewBar({
  view,
  pinned,
  busy,
  onPin,
}: {
  view: JarvisView;
  pinned: JarvisPinnedView | undefined;
  busy: boolean;
  onPin: () => void;
}) {
  const { status, transcript } = useJarvis();
  return (
    <View style={styles.viewBar}>
      <View style={styles.live}>
        <Orb compact />
        <Text variant="subheadline" tone="secondary" numberOfLines={1}>
          {activityLabel(transcript.activity, status)}
        </Text>
      </View>
      <HeaderButton
        symbol={pinned ? "pin.fill" : "pin"}
        label={pinned ? `Unpin ${view.title}` : `Pin ${view.title}`}
        onPress={busy ? () => undefined : onPin}
      />
      <HeaderButton
        symbol="xmark"
        label="Close view"
        onPress={() => {
          haptics.light();
          showJarvisView(null);
        }}
      />
    </View>
  );
}

export function JarvisScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { status, transcript, muted, message, weatherAttribution, view } =
    useJarvis();
  const pins = usePinned();
  const [pinning, setPinning] = useState(false);
  const now = useNow(view !== null, 60_000).getTime();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const viewScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const live = status === "live";

  const pinnedOnScreen = view
    ? pins.views?.find((entry) => entry.request === view.request)
    : undefined;

  useEffect(() => {
    if (!view) scroll.current?.scrollToEnd({ animated: true });
  }, [transcript.turns, view]);

  useEffect(() => {
    if (view) viewScroll.current?.scrollTo({ y: 0, animated: false });
  }, [view]);

  const togglePin = async () => {
    if (!view) return;
    haptics.selection();
    pins.clearError();
    if (pinnedOnScreen) {
      pins.unpin(pinnedOnScreen);
      return;
    }
    setPinning(true);
    try {
      await pinJarvisView(view);
      haptics.success();
    } catch (cause) {
      pins.fail(cause);
    } finally {
      setPinning(false);
    }
  };

  const meta = pinnedOnScreen
    ? pins.refreshing.has(pinnedOnScreen.id)
      ? "Pinned · Refreshing"
      : `Pinned · ${ago(pinnedOnScreen.composedAt, now)}`
    : undefined;

  const error = message ?? transcript.error ?? pins.error;
  const lastTurn = transcript.turns[transcript.turns.length - 1];

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {view ? (
        <ViewBar
          view={view}
          pinned={pinnedOnScreen}
          busy={pinning}
          onPin={() => void togglePin()}
        />
      ) : (
        <View style={styles.header}>
          <PageHeader title="Jarvis">
            <HeaderButton
              symbol="square.and.pencil"
              label="New conversation"
              onPress={() => {
                haptics.light();
                newJarvisConversation();
              }}
            />
            <HeaderButton
              symbol="key"
              label="Authenticator"
              onPress={() => router.push("/authenticator")}
            />
            <HeaderButton
              symbol="gearshape"
              label="Settings"
              onPress={() => router.push("/settings")}
            />
          </PageHeader>
          <PinnedStrip
            views={pins.views}
            error={pins.queryError}
            refreshing={pins.refreshing}
            onOpen={pins.open}
            onRefresh={pins.refreshOne}
            onUnpin={pins.unpin}
            onMove={pins.move}
          />
        </View>
      )}

      {error ? (
        <View style={styles.notice}>
          <Notice message={error} />
        </View>
      ) : null}

      {view ? (
        <Animated.View
          key={view.request}
          entering={FadeIn.duration(180)}
          style={styles.flex}
        >
          <Hairline />
          <ScrollView
            ref={viewScroll}
            style={styles.flex}
            contentContainerStyle={styles.viewContent}
          >
            <JarvisViewContent view={view} meta={meta} />
          </ScrollView>
          {lastTurn?.text ? (
            <View style={styles.lastTurn}>
              <Hairline />
              <Text
                variant="footnote"
                tone={lastTurn.role === "user" ? "tertiary" : "secondary"}
                numberOfLines={2}
                style={styles.lastTurnText}
              >
                {lastTurn.text}
              </Text>
            </View>
          ) : null}
        </Animated.View>
      ) : (
        <>
          <Orb />
          <Text variant="headline" align="center" style={styles.activity}>
            {activityLabel(transcript.activity, status)}
          </Text>
          <ScrollView
            ref={scroll}
            style={styles.transcript}
            contentContainerStyle={styles.transcriptContent}
          >
            {transcript.turns.map((turn, index) => (
              <View key={turn.id}>
                {index > 0 ? <Hairline /> : null}
                <Turn turn={turn} />
              </View>
            ))}
          </ScrollView>
        </>
      )}

      {weatherAttribution ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => void Linking.openURL(weatherAttribution)}
          style={styles.attribution}
        >
          <Text variant="caption2" tone="tertiary" align="center">
            Weather · Legal
          </Text>
        </Pressable>
      ) : null}

      <View
        style={[styles.controls, { paddingBottom: insets.bottom + spacing.sm }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={muted ? "Unmute" : "Mute"}
          disabled={!live}
          onPress={() => {
            haptics.selection();
            setJarvisMuted(!muted);
          }}
          style={[styles.control, !live && styles.disabled]}
        >
          <SymbolView
            name={muted ? "mic.slash.fill" : "mic.fill"}
            size={20}
            tintColor={muted ? colors.destructive : colors.label}
          />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={live ? "End" : "Talk"}
          onPress={() => {
            haptics.impact();
            toggleJarvis();
          }}
          style={[
            styles.control,
            styles.primary,
            live && { backgroundColor: colors.destructive },
          ]}
        >
          <SymbolView
            name={
              live || status === "starting" ? "phone.down.fill" : "waveform"
            }
            size={22}
            tintColor={colors.onTint}
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  flex: { flex: 1 },
  header: { paddingHorizontal: spacing.lg },
  viewBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  live: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  dotWrap: {
    width: DOT * 2,
    height: DOT * 2,
    alignItems: "center",
    justifyContent: "center",
  },
  orbWrap: {
    alignSelf: "center",
    width: ORB * 1.6,
    height: ORB * 1.6,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.lg,
  },
  halo: {
    position: "absolute",
    borderWidth: StyleSheet.hairlineWidth * 2,
    opacity: 0.45,
  },
  activity: { marginTop: spacing.sm },
  notice: { paddingHorizontal: spacing.lg, marginTop: spacing.sm },
  viewContent: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xxl,
  },
  lastTurn: { paddingHorizontal: spacing.lg },
  lastTurnText: { paddingTop: spacing.sm },
  transcript: { flex: 1, marginTop: spacing.lg },
  transcriptContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  turn: { paddingVertical: spacing.md, gap: spacing.xxs },
  partial: { opacity: 0.6 },
  controls: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: spacing.xl,
    paddingTop: spacing.md,
  },
  control: {
    width: 52,
    height: 52,
    borderRadius: radius.pill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.secondaryBackground,
  },
  primary: { width: 64, height: 64, backgroundColor: colors.tint },
  disabled: { opacity: 0.4 },
  attribution: { paddingTop: spacing.sm },
});
