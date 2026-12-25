"use client";

import { useCallback, useEffect, useState } from "react";

import { type Overview, overviewSchema } from "@/lib/contract";

const POLL_MS = 3_000;

/** The queue as it moves, for as long as the page is being looked at. */
export function useOverview(initial: Overview) {
  const [overview, setOverview] = useState(initial);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/queue", {
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401) location.reload();
      if (response.ok) {
        setOverview(overviewSchema.parse(await response.json()));
      }
    } catch {
      // The next one is seconds away.
    }
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      if (!document.hidden) await refresh();
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refresh]);

  return { overview, refresh };
}
