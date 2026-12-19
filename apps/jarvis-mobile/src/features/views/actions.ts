import type { JarvisViewAction } from "@repo/schemas";
import * as Linking from "expo-linking";
import { sayToJarvis } from "@/features/jarvis/session";

export function runViewAction(action: JarvisViewAction) {
  if ("say" in action) {
    void sayToJarvis(action.say).catch(() => undefined);
    return;
  }
  void Linking.openURL(action.url).catch(() => undefined);
}
