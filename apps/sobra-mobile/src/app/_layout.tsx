import "@/lib/polyfills";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  DarkTheme,
  DefaultTheme,
  SplashScreen,
  Stack,
  ThemeProvider,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect } from "react";
import { AppState, useColorScheme, useWindowDimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { MemberGate, useMember } from "@/features/shell/member";
import { SignIn } from "@/features/shell/sign-in";
import {
  filterStore,
  noFilters,
  searchStore,
} from "@/features/spending/filters";
import { session, useSession } from "@/lib/auth";
import { refreshPush, useNotificationLinks } from "@/lib/push";
import { queryClient, wireFocus } from "@/lib/query";
import { resumeShops, stopShops } from "@/lib/shop-alerts";
import { checkUpdate } from "@/lib/update";
import { useColors } from "@/ui";

void SplashScreen.preventAutoHideAsync();
void session.hydrate();

// Before the sign-in screen renders: clearing the cache in an effect would also
// cancel the request that screen has just started.
let before = session.getState().status;
session.subscribe(() => {
  const { status } = session.getState();
  if (before === "signed-in" && status === "signed-out") {
    void stopShops();
    queryClient.clear();
    filterStore.set(noFilters);
    searchStore.set("");
  }
  before = status;
});

export default function RootLayout() {
  const { status } = useSession();
  const colors = useColors();
  const { fontScale } = useWindowDimensions();
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;

  useEffect(() => wireFocus(), []);

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(colors.ground);
  }, [colors.ground]);

  useEffect(() => {
    if (status !== "loading") void SplashScreen.hideAsync();
  }, [status]);

  if (status === "loading") return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.ground }}>
      <ThemeProvider
        value={{
          ...base,
          colors: {
            ...base.colors,
            primary: colors.primary,
            background: colors.ground,
            card: colors.ground,
            text: colors.ink,
            border: colors.hairline,
          },
        }}
      >
        <QueryClientProvider client={queryClient}>
          {status === "signed-in" ? (
            <MemberGate>
              {/* iOS keeps the old heights when the text size changes under it. */}
              <Screens key={fontScale} />
            </MemberGate>
          ) : (
            <SignIn />
          )}
          <StatusBar style="auto" />
        </QueryClientProvider>
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

const task = { presentation: "modal" } as const;

function Screens() {
  useNotificationLinks();
  const { subject } = useMember();
  useEffect(() => {
    const refresh = () => {
      void refreshPush();
      void resumeShops(subject);
      void checkUpdate();
    };
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => subscription.remove();
  }, [subject]);
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" />
      <Stack.Screen name="to-check" options={task} />
      <Stack.Screen name="filters" options={task} />
      <Stack.Screen name="add-payment" options={task} />
      <Stack.Screen name="edit-budget" options={task} />
      <Stack.Screen name="suggested-budgets" options={task} />
      <Stack.Screen name="edit-bill" options={task} />
      <Stack.Screen name="edit-category" options={task} />
      <Stack.Screen name="add-cash" options={task} />
    </Stack>
  );
}
