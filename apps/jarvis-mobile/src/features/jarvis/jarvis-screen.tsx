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
import { getToolLabel } from "@repo/schemas";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef } from "react";
import {
  type ColorValue,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  newJarvisConversation,
  setJarvisMuted,
  toggleJarvis,
  useJarvis,
  useJarvisLevels,
} from "./session";
import type { JarvisActivity, TranscriptTurn } from "./transcript";

const ORB = 132;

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

function Orb() {
  const { status, transcript } = useJarvis();
  const levels = useJarvisLevels();
  const scale = useSharedValue(1);

  useEffect(() => {
    const level = Math.max(levels.input, levels.output);
    scale.value = withSpring(1 + Math.min(level, 1) * 0.35, {
      damping: 14,
      stiffness: 180,
    });
  }, [levels, scale]);

  const style = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={status === "live" ? "End" : "Talk"}
      onPress={() => {
        haptics.impact();
        toggleJarvis();
      }}
      style={styles.orbWrap}
    >
      <Animated.View
        style={[
          styles.orb,
          { backgroundColor: orbColor(transcript.activity, status) },
          style,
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

export function JarvisScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { status, transcript, muted, message, weatherAttribution } =
    useJarvis();
  const scroll = useRef<ScrollView>(null);
  const live = status === "live";

  useEffect(() => {
    scroll.current?.scrollToEnd({ animated: true });
  }, [transcript.turns]);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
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
            symbol="slider.horizontal.3"
            label="Voice"
            onPress={() => router.push("/more/settings")}
          />
        </PageHeader>
      </View>

      <Orb />
      <Text variant="headline" align="center" style={styles.activity}>
        {activityLabel(transcript.activity, status)}
      </Text>

      {message ? (
        <View style={styles.notice}>
          <Notice message={message} />
        </View>
      ) : transcript.error ? (
        <View style={styles.notice}>
          <Notice message={transcript.error} />
        </View>
      ) : null}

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

      <View style={[styles.controls, { paddingBottom: insets.bottom + 72 }]}>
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
  header: { paddingHorizontal: spacing.lg },
  orbWrap: {
    alignSelf: "center",
    width: ORB * 1.5,
    height: ORB * 1.5,
    alignItems: "center",
    justifyContent: "center",
    marginTop: spacing.lg,
  },
  orb: { width: ORB, height: ORB, borderRadius: ORB / 2 },
  activity: { marginTop: spacing.sm },
  notice: { paddingHorizontal: spacing.lg, marginTop: spacing.md },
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
