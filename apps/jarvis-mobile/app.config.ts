import themeFonts from "@repo/native-ui/fonts";
import type { ConfigContext, ExpoConfig } from "expo/config";
import packageJson from "./package.json";

export const BUNDLE_IDENTIFIER = "com.denizlg24.jarvis";
/** Shared by the app, its widgets and the Share extension: snapshots, the Hours overview and the session keychain item. */
export const APP_GROUP = `group.${BUNDLE_IDENTIFIER}`;
/** Not a secret: it is in every signed binary. */
const APPLE_TEAM_ID = "L6U3NB38AN";

const site = process.env.EXPO_PUBLIC_JARVIS_SITE ?? "https://denizlg24.com";
// Builds from this Mac carry a development profile, which registers with
// sandbox APNs; the server stores the environment with each device.
const apsEnvironment =
  process.env.JARVIS_IOS_APS_ENVIRONMENT === "production"
    ? "production"
    : "development";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Jarvis",
  slug: "jarvis",
  scheme: ["jarvis", BUNDLE_IDENTIFIER],
  version: packageJson.version,
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  platforms: ["ios"],
  ios: {
    bundleIdentifier: BUNDLE_IDENTIFIER,
    appleTeamId: APPLE_TEAM_ID,
    buildNumber: process.env.JARVIS_IOS_BUILD_NUMBER ?? "1",
    supportsTablet: false,
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      JarvisAppGroup: APP_GROUP,
      JarvisSite: site,
      JarvisApsEnvironment: apsEnvironment,
      NSSupportsLiveActivities: true,
      NSSupportsLiveActivitiesFrequentUpdates: true,
      // The conversation keeps going with the screen off or the app put away.
      UIBackgroundModes: ["audio", "remote-notification"],
      NSMicrophoneUsageDescription:
        "Jarvis listens while a conversation is open.",
      NSAlarmKitUsageDescription:
        "Jarvis sets the alarms and timers you ask for.",
      NSAppleMusicUsageDescription: "Jarvis plays the music you ask for.",
      NSLocationWhenInUseUsageDescription:
        "Jarvis uses where you are for weather, briefings and place reminders.",
      NSLocationAlwaysAndWhenInUseUsageDescription:
        "Jarvis reminds you when you arrive at or leave a place, even with the app closed.",
      NSCameraUsageDescription: "Jarvis looks at what you show it.",
      NSPhotoLibraryUsageDescription:
        "Jarvis looks at your latest photo or screenshot when you ask.",
      NSRemindersFullAccessUsageDescription:
        "Jarvis adds, lists and completes your reminders.",
      LSApplicationQueriesSchemes: ["shortcuts", "music"],
    },
  },
  plugins: [
    "expo-router",
    ["expo-font", { fonts: themeFonts }],
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        imageWidth: 96,
        resizeMode: "contain",
        backgroundColor: "#f9f8f6",
        dark: { backgroundColor: "#303630" },
      },
    ],
    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "18.0",
          // Compile Expo views against this app's React Native headers. The
          // precompiled module binary crashes in ExpoViewProps at launch.
          usePrecompiledModules: false,
        },
      },
    ],
    ["expo-notifications", { mode: apsEnvironment }],
    "./plugins/with-jarvis-targets",
  ],
  extra: { site, apsEnvironment },
});
