import { JarvisNative } from "@modules/jarvis-native";
import { createNativeAuth, type SessionStore } from "@repo/native-auth";
import { expoAuthPlatform } from "@repo/native-auth/expo";
import { clearLocal } from "@/features/notifications/schedule";
import { REDIRECT_URI, SITE } from "./config";

let memory: string | null = null;

/**
 * The App Group keychain, so widgets, App Intents and the Share extension
 * sign in with the same session. Expo Go keeps it in memory.
 */
const store: SessionStore = {
  read: async () => (JarvisNative ? JarvisNative.getSession() : memory),
  write: async (json) => {
    if (JarvisNative) JarvisNative.setSession(json);
    else memory = json;
  },
};

export const auth = createNativeAuth({
  site: SITE,
  redirectUri: REDIRECT_URI,
  store,
  platform: expoAuthPlatform((input, init) => fetch(input, init)),
  onSignedOut: () => {
    void JarvisNative?.clear();
    void clearLocal().catch(() => undefined);
  },
});
