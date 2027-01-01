import type { ConfigContext, ExpoConfig } from "expo/config";
import packageJson from "./package.json";
import fonts from "./plugins/fonts.cjs";

export const BUNDLE_IDENTIFIER = "com.denizlg24.sobra";
/** Not a secret: it is in every signed binary. */
const APPLE_TEAM_ID = "L6U3NB38AN";

const apiUrl = process.env.EXPO_PUBLIC_API_URL ?? "https://sobra.denizlg24.com";
/** Device builds from Xcode are signed for development, so sandbox APNs. */
const apsEnvironment =
  process.env.SOBRA_IOS_APS_ENVIRONMENT === "production"
    ? "production"
    : "development";
// Without it the app builds, and Android phones cannot be reached by push.
const googleServicesFile = process.env.SOBRA_GOOGLE_SERVICES_FILE;

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Sobra",
  slug: "sobra",
  scheme: BUNDLE_IDENTIFIER,
  version: packageJson.version,
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "automatic",
  platforms: ["ios", "android"],
  ios: {
    bundleIdentifier: BUNDLE_IDENTIFIER,
    appleTeamId: APPLE_TEAM_ID,
    buildNumber: process.env.SOBRA_IOS_BUILD_NUMBER ?? "1",
    supportsTablet: false,
    config: { usesNonExemptEncryption: false },
  },
  android: {
    package: BUNDLE_IDENTIFIER,
    // Android refuses an APK over one with a higher code.
    versionCode: Number(process.env.SOBRA_ANDROID_VERSION_CODE ?? "1"),
    adaptiveIcon: {
      foregroundImage: "./assets/android-icon-foreground.png",
      monochromeImage: "./assets/android-icon-foreground.png",
      backgroundColor: "#ffffff",
    },
    blockedPermissions: ["android.permission.SYSTEM_ALERT_WINDOW"],
    ...(googleServicesFile ? { googleServicesFile } : {}),
  },
  plugins: [
    "expo-router",
    [
      "expo-location",
      {
        locationWhenInUsePermission:
          "Find nearby shops where you have spent money.",
        locationAlwaysAndWhenInUsePermission:
          "Show your budget when you arrive at a familiar shop, even when Sobra is closed.",
        locationAlwaysPermission: false,
        motionUsagePermission: false,
        isIosBackgroundLocationEnabled: true,
        isAndroidBackgroundLocationEnabled: true,
        isAndroidForegroundServiceEnabled: false,
        isAndroidMotionActivityEnabled: false,
      },
    ],
    ["expo-font", { fonts }],
    ["expo-secure-store", { faceIDPermission: false }],
    [
      "@react-native-community/datetimepicker",
      {
        android: {
          datePicker: { colorAccent: { light: "#00785c", dark: "#2f9e80" } },
        },
      },
    ],
    [
      "expo-splash-screen",
      {
        image: "./assets/splash-icon.png",
        imageWidth: 96,
        resizeMode: "contain",
        backgroundColor: "#ffffff",
        dark: {
          image: "./assets/splash-icon-dark.png",
          backgroundColor: "#121513",
        },
      },
    ],
    [
      "expo-build-properties",
      {
        ios: { deploymentTarget: "17.0" },
        android: {
          minSdkVersion: 26,
          usesCleartextTraffic: apiUrl.startsWith("http://"),
        },
      },
    ],
    [
      "expo-notifications",
      {
        mode: apsEnvironment,
        icon: "./assets/notification-icon.png",
        color: "#00785c",
        defaultChannel: "default",
      },
    ],
    // iOS 27 refuses to launch an app without the UIScene life cycle.
    "./plugins/with-scenes",
  ],
  extra: { apiUrl, apsEnvironment },
});
