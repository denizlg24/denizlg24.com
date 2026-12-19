import { JarvisNative } from "@modules/jarvis-native";
import { useRouter } from "expo-router";
import { useEffect } from "react";
import { AppState } from "react-native";
import { pathFromUrl } from "@/features/notifications/routing";
import { sessionForLink } from "./links";
import { startJarvis, wireJarvis } from "./session";

/**
 * Keeps the voice session's native listeners up for the app's lifetime, so a
 * conversation survives switching tabs; starts listening when Siri, the
 * Action Button or the Control Center button opened the app, and opens the
 * screen of a tapped Spotlight result.
 */
export function JarvisRuntime() {
  const router = useRouter();

  useEffect(() => wireJarvis(), []);

  useEffect(() => {
    const take = () => {
      const link = JarvisNative?.takePendingUrl() ?? null;
      const request = sessionForLink(link);
      if (request) {
        router.navigate("/");
        void startJarvis(request);
        return;
      }
      const path = pathFromUrl(link);
      if (path) router.push(path);
    };
    take();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      take();
      // A Spotlight activity can be delivered just after the scene turns active.
      setTimeout(take, 400);
    });
    return () => subscription.remove();
  }, [router]);

  return null;
}
