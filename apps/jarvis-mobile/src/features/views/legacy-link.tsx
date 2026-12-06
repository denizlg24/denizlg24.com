import { useLocalSearchParams, usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { sayToJarvis } from "@/features/jarvis/session";
import { legacyTarget } from "./legacy-links";

/** Old cockpit paths from widgets, intents, Spotlight and notifications. */
export function LegacyLink() {
  const pathname = usePathname();
  const params = useLocalSearchParams();
  const router = useRouter();
  const handled = useRef(false);

  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const target = legacyTarget(pathname, params);
    if (target.href === "/" && router.canDismiss()) router.dismissTo("/");
    else router.replace(target.href);
    if (target.say) void sayToJarvis(target.say).catch(() => undefined);
  }, [pathname, params, router]);

  return null;
}
