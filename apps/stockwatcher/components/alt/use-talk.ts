"use client";

import useSWR from "swr";
import { api } from "@/components/shared";
import type { RedditTalk } from "@/lib/talk";
import type { Talk } from "@/lib/talk/topics";

const MINUTE = 60_000;

/** StockTwits posts with what each is about; without a ticker, the day's best liked. */
export function useStocktwitsTalk(ticker?: string, wanted = true) {
  const { data, error, isLoading, mutate } = useSWR<Talk, Error>(
    wanted
      ? `/api/talk${ticker ? `?${new URLSearchParams({ symbol: ticker })}` : ""}`
      : null,
    api,
    {
      refreshInterval: (latest) => (latest?.pending ? 5_000 : 5 * MINUTE),
      revalidateOnFocus: false,
      errorRetryCount: 1,
      keepPreviousData: true,
    },
  );
  return { data, error, isLoading, retry: () => void mutate() };
}

export function useRedditTalk(ticker?: string) {
  return useSWR<RedditTalk, Error>(
    `/api/talk?${new URLSearchParams({ source: "reddit", ...(ticker ? { symbol: ticker } : {}) })}`,
    api,
    {
      refreshInterval: 15 * MINUTE,
      revalidateOnFocus: false,
      errorRetryCount: 1,
    },
  );
}
