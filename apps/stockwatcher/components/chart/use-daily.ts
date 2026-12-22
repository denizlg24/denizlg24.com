"use client";

import useSWR from "swr";
import { api } from "@/components/shared";
import type { MarketSeries, Quote } from "@/lib/models";
import type { Range } from "@/lib/universes";

/** Daily bars with about four years of history before the range. */
export function useDailyBars(ticker: string, range: Range = "2Y") {
  return useSWR<MarketSeries>(
    `/api/market?${new URLSearchParams({ symbol: ticker, range, interval: "1d", warmup: "1" })}`,
    api,
    { revalidateOnFocus: false, errorRetryCount: 1 },
  );
}

/** Whether today's session is over, so its volume is final. */
export function sessionEnded(quote: Quote | null | undefined) {
  const market = quote?.market;
  const now = Date.now() / 1000;
  return market != null && (now >= market.close || now < market.open);
}
