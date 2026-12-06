import { useAuthState } from "@repo/native-auth/react";
import {
  navigationFonts,
  useNavigationColors,
  useStackOptions,
} from "@repo/native-ui";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  DarkTheme,
  DefaultTheme,
  SplashScreen,
  Stack,
  type Theme,
  ThemeProvider,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect } from "react";
import { useColorScheme } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { JarvisRuntime } from "@/features/jarvis/runtime";
import { SignIn } from "@/features/shell/sign-in";
import { BackgroundSync } from "@/features/sync/background-sync";
import { auth } from "@/lib/auth";
import {
  forgetQueries,
  queryClient,
  restoreQueries,
  wireFocus,
} from "@/lib/query";

void SplashScreen.preventAutoHideAsync();
void auth.hydrate();
restoreQueries();

export const unstable_settings = { initialRouteName: "index" };

function useNavigationTheme(): Theme {
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;
  const colors = useNavigationColors();
  return {
    ...base,
    colors: { ...base.colors, ...colors },
    fonts: navigationFonts,
  };
}

export default function RootLayout() {
  const theme = useNavigationTheme();
  const stackOptions = useStackOptions();
  const state = useAuthState(auth);

  useEffect(() => wireFocus(), []);

  useEffect(() => {
    if (state.status !== "loading") void SplashScreen.hideAsync();
    if (state.status === "signed-out") {
      queryClient.clear();
      forgetQueries();
    }
  }, [state.status]);

  if (state.status === "loading") return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider value={theme}>
        <QueryClientProvider client={queryClient}>
          {state.status === "signed-in" ? (
            <>
              <BackgroundSync />
              <JarvisRuntime />
              <Stack screenOptions={stackOptions}>
                <Stack.Screen name="index" options={{ headerShown: false }} />
                <Stack.Screen name="authenticator" />
                <Stack.Screen name="settings" />
                <Stack.Screen name="ai-connections" />
                <Stack.Screen name="listen" options={{ headerShown: false }} />
                <Stack.Screen name="brief" options={{ headerShown: false }} />
                <Stack.Screen name="jarvis" options={{ headerShown: false }} />
                <Stack.Screen
                  name="oauth/callback"
                  options={{ headerShown: false }}
                />
                <Stack.Screen
                  name="+not-found"
                  options={{ headerShown: false, animation: "none" }}
                />
              </Stack>
            </>
          ) : (
            <SignIn />
          )}
        </QueryClientProvider>
        <StatusBar style="auto" />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}
