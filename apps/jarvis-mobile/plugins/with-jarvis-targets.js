// CommonJS on purpose: Expo compiles app.config.ts but requires local plugins
// as plain JavaScript.
const {
  withAppCapabilities,
  withAppSources,
  withExtensionTarget,
  withoutScriptSandboxing,
  withSceneLifecycle,
} = require("@repo/expo-ios-targets");

const SHARED = "modules/jarvis-native/ios/Shared";
const INTENTS = "modules/jarvis-native/ios/Intents";

/**
 * The widget extension (Hours shift and week widgets, the shift Live
 * Activity, AlarmKit's countdown, Control Center controls, Today, board
 * todos, next class, budget, watchlist), the share extension that saves
 * notes, and the App Intents behind every button in them, Siri and the
 * Action Button.
 *
 * The intents are compiled into the app too: a `LiveActivityIntent` runs in
 * the app's process, the only one allowed to change an activity, and Xcode
 * extracts App Shortcuts metadata from the app's own sources only. There
 * they use the `JarvisNative` pod's copy of `Shared/`; the extensions, which
 * link no pods, compile their own. `JARVIS_EXTENSION` keeps ActivityKit
 * writes out of them.
 *
 * @type {import("expo/config-plugins").ConfigPlugin}
 */
module.exports = (config) => {
  const appGroup = `group.${config.ios.bundleIdentifier}`;
  const shared = {
    JarvisAppGroup: appGroup,
    JarvisSite: config.ios.infoPlist.JarvisSite,
  };
  config = withAppCapabilities(config, {
    entitlements: {
      "com.apple.security.application-groups": [appGroup],
      "com.apple.developer.usernotifications.time-sensitive": true,
      "com.apple.developer.weatherkit": true,
    },
  });
  config = withExtensionTarget(config, {
    name: "JarvisWidgetExtension",
    bundleSuffix: "widgets",
    displayName: "Jarvis",
    sources: ["targets/widgets", SHARED, INTENTS],
    deploymentTarget: "18.0",
    swiftConditions: ["JARVIS_EXTENSION", "JARVIS_WIDGET_EXTENSION"],
    entitlements: { "com.apple.security.application-groups": [appGroup] },
    infoPlist: { ...shared, NSSupportsLiveActivities: true },
  });
  // URL, text or image from any app's share sheet becomes a note.
  config = withExtensionTarget(config, {
    name: "JarvisShareExtension",
    kind: "share",
    principalClass: "ShareViewController",
    bundleSuffix: "share",
    displayName: "Jarvis",
    sources: ["targets/share", SHARED],
    deploymentTarget: "18.0",
    swiftConditions: ["JARVIS_EXTENSION", "JARVIS_SHARE_EXTENSION"],
    entitlements: { "com.apple.security.application-groups": [appGroup] },
    infoPlist: shared,
  });
  config = withAppSources(config, {
    group: "JarvisIntents",
    sources: [INTENTS, "targets/app"],
  });
  config = withSceneLifecycle(config);
  return withoutScriptSandboxing(config);
};
