import { router } from "expo-router";
import { ChevronLeft, X } from "lucide-react-native";
import { type ReactNode, useEffect, useState } from "react";
import {
  Keyboard,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { queryClient } from "@/lib/query";
import { Button } from "./button";
import { Text } from "./text";
import { GUTTER, HAIRLINE, TARGET, useColors } from "./theme";

/** Reads everything again on a pull, unless the screen has its own idea. */
export function usePull(work?: () => Promise<unknown>) {
  const [pulling, setPulling] = useState(false);
  const pull = () => {
    setPulling(true);
    void (work ?? (() => queryClient.refetchQueries({ type: "active" })))()
      .catch(() => undefined)
      .finally(() => setPulling(false));
  };
  return { pulling, pull };
}

export function Refresh({
  pulling,
  pull,
  ...props
}: ReturnType<typeof usePull>) {
  const colors = useColors();
  return (
    <RefreshControl
      {...props}
      refreshing={pulling}
      onRefresh={pull}
      tintColor={colors.muted}
      colors={[colors.primary]}
      progressBackgroundColor={colors.surface}
    />
  );
}

export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}

export function IconButton({
  icon: Icon,
  label,
  onPress,
}: {
  icon: typeof ChevronLeft;
  label: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.5 : 1 }]}
    >
      <Icon color={colors.ink} size={24} strokeWidth={2} />
    </Pressable>
  );
}

/** Back, the name of the screen, and at most one thing to do. */
export function BackBar({
  title,
  right,
}: {
  title: string;
  right?: ReactNode;
}) {
  const { top } = useSafeAreaInsets();
  const colors = useColors();
  return (
    <View
      style={[
        styles.bar,
        { paddingTop: top + 4, backgroundColor: colors.ground },
      ]}
    >
      <IconButton icon={ChevronLeft} label="Back" onPress={goBack} />
      <Text size="title" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {right}
    </View>
  );
}

/** The quiet line above a tab's headline figure. */
export function TopLine({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <View style={styles.top}>
      <Text
        weight="bold"
        accessibilityRole="header"
        numberOfLines={1}
        style={styles.topTitle}
      >
        {title}
      </Text>
      {children}
    </View>
  );
}

export function TabScreen({
  children,
  onPull,
}: {
  children: ReactNode;
  onPull?: () => Promise<unknown>;
}) {
  const { top } = useSafeAreaInsets();
  const colors = useColors();
  const pull = usePull(onPull);
  return (
    <View style={{ flex: 1, paddingTop: top, backgroundColor: colors.ground }}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={<Refresh {...pull} />}
      >
        {children}
      </ScrollView>
    </View>
  );
}

export function PushedScreen({
  title,
  right,
  children,
}: {
  title: string;
  right?: ReactNode;
  children: ReactNode;
}) {
  const colors = useColors();
  const pull = usePull();
  const keyboard = useKeyboardHeight();
  return (
    <View style={{ flex: 1, backgroundColor: colors.ground }}>
      <BackBar title={title} right={right} />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(40, keyboard) },
        ]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<Refresh {...pull} />}
      >
        {children}
      </ScrollView>
    </View>
  );
}

/** Both windows draw behind the keyboard, so screens make room for it. */
export function useKeyboardHeight(): number {
  const { bottom } = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const ios = Platform.OS === "ios";
    const shown = Keyboard.addListener(
      ios ? "keyboardWillShow" : "keyboardDidShow",
      (event) => setHeight(event.endCoordinates.height),
    );
    const hidden = Keyboard.addListener(
      ios ? "keyboardWillHide" : "keyboardDidHide",
      () => setHeight(0),
    );
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  // Android counts the keyboard from the top of the navigation bar.
  return height > 0 && Platform.OS === "android" ? height + bottom : height;
}

export function FormHead({
  title,
  right,
  onClose = goBack,
}: {
  title: string;
  right?: ReactNode;
  onClose?: () => void;
}) {
  const { top } = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.form,
        // An iOS sheet starts below the status bar already.
        { paddingTop: Platform.OS === "ios" ? 14 : top + 8 },
      ]}
    >
      <Text size="title" accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {right}
      <IconButton icon={X} label="Close" onPress={onClose} />
    </View>
  );
}

/** A task of its own: closed with the cross, finished with the one button. */
export function FormScreen({
  title,
  submit,
  onSubmit,
  disabled = false,
  busy = false,
  error,
  right,
  children,
}: {
  title: string;
  submit?: string;
  onSubmit?: () => void;
  disabled?: boolean;
  busy?: boolean;
  error?: string | null;
  right?: ReactNode;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const keyboard = useKeyboardHeight();
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.ground,
        paddingBottom: keyboard || insets.bottom,
      }}
    >
      <FormHead title={title} right={right} />
      <ScrollView
        contentContainerStyle={styles.formContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
      >
        {children}
      </ScrollView>
      {submit && onSubmit ? (
        <View
          style={[
            styles.foot,
            { borderTopColor: colors.hairline, borderTopWidth: HAIRLINE },
          ]}
        >
          {error ? (
            <Text tone="over" weight="medium" role="alert">
              {error}
            </Text>
          ) : null}
          <Button
            label={submit}
            onPress={onSubmit}
            disabled={disabled}
            busy={busy}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: GUTTER - 14,
    paddingRight: GUTTER,
  },
  title: { flex: 1, paddingVertical: 8 },
  icon: {
    width: TARGET,
    height: TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  top: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: TARGET,
  },
  topTitle: { flexGrow: 1, flexShrink: 0 },
  content: { paddingHorizontal: GUTTER, paddingBottom: 40 },
  form: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: GUTTER,
    paddingRight: GUTTER - 14,
    paddingBottom: 4,
  },
  formContent: { paddingHorizontal: GUTTER, paddingBottom: 28, gap: 20 },
  foot: { paddingHorizontal: GUTTER, paddingVertical: 12, gap: 10 },
});
