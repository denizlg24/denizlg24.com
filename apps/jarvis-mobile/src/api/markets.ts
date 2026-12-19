import { JarvisNative } from "@modules/jarvis-native";
import type { QuotesResponse, WatchlistsResponse } from "@repo/schemas/markets";
import { useQuery } from "@tanstack/react-query";
import { widgetQuotes } from "@/features/money/quotes";
import { api } from "@/lib/api";

/**
 * The provider allows 50 requests an hour for everything the owner runs, so
 * the watchlist widget is fed one batched call every quarter hour at most.
 */
const WIDGET_QUOTES_MS = 15 * 60_000;

export function useWatchlists() {
  return useQuery({
    queryKey: ["markets", "watchlists"],
    queryFn: async () =>
      (await api.request<WatchlistsResponse>("markets/watchlists")).watchlists,
    staleTime: 60 * 60_000,
  });
}

/** Quotes for the watchlist widget, written to the App Group as they land. */
export function useWidgetQuotes(tickers: string[]) {
  const sorted = [...new Set(tickers)].sort();
  return useQuery({
    queryKey: ["markets", "quotes", sorted.join(",")],
    enabled: sorted.length > 0,
    staleTime: WIDGET_QUOTES_MS,
    refetchInterval: WIDGET_QUOTES_MS,
    queryFn: async () => {
      const result = await api.request<QuotesResponse>("markets/quotes", {
        query: { tickers: sorted.join(",") },
      });
      JarvisNative?.setWatchlist(
        JSON.stringify(widgetQuotes(tickers, result.quotes)),
      );
      return result;
    },
  });
}
