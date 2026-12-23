"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-reads the server's view on a beat while the tab is visible. */
export function useRefresh(everyMs: number, enabled = true) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => {
      if (document.visibilityState === "visible" && navigator.onLine)
        router.refresh();
    };
    const timer = setInterval(refresh, everyMs);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router, everyMs, enabled]);
}
