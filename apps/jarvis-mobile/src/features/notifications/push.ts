import { JarvisNative } from "@modules/jarvis-native";
import type {
  DashboardNotificationPrefs,
  MobileDeviceInput,
} from "@repo/schemas";
import * as Notifications from "expo-notifications";

/**
 * Tells the server where to reach this phone and which kinds it wants. Sent
 * on every launch, because APNs can rotate the token, and again whenever a
 * toggle changes, because the server filters remote pushes itself.
 */
export async function registerForPush(prefs: DashboardNotificationPrefs) {
  if (!JarvisNative) return;
  const permission = await Notifications.getPermissionsAsync();
  const granted =
    permission.granted ||
    (permission.canAskAgain &&
      (
        await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowSound: true, allowBadge: false },
        })
      ).granted);
  if (!granted) return;
  const token = await Notifications.getDevicePushTokenAsync();
  if (typeof token.data !== "string") return;
  const push: Pick<MobileDeviceInput, "pushToken" | "notifications"> = {
    pushToken: token.data,
    notifications: prefs,
  };
  // Native code sends the whole registration, with the Live Activity tokens.
  await JarvisNative.setPushRegistration(JSON.stringify(push));
}

/** Before signing out, while the session can still call the API. */
export async function forgetPush() {
  await JarvisNative?.forgetDevice().catch(() => undefined);
}
