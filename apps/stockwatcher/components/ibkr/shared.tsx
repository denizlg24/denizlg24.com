"use client";

import useSWR from "swr";
import { isMissing } from "@/components/options/parts";
import { api } from "@/components/shared";
import type { AltResult } from "@/lib/alt/types";

export const QUOTES_MS = 2_000;
const RETRY_MS = 3_000;
const SLOWEST_RETRY_MS = 15_000;

export type Feed<T> = {
  data: AltResult<T> | undefined;
  error: Error | undefined;
  /** The last reading is shown, but the feed has stopped answering. */
  broken: boolean;
  retry: () => void;
};

/** One IBKR dataset, read again while the page is visible; null reads nothing. */
export function useIbkrFeed<T>(
  dataset: "quotes" | "listing" | "book" | "bonds",
  params: Record<string, string> | null,
  refreshMs: number | ((latest: AltResult<T> | undefined) => number),
): Feed<T> {
  const { data, error, mutate } = useSWR<AltResult<T>, Error>(
    params
      ? `/api/alt?${new URLSearchParams({ dataset: `ibkr.${dataset}`, ...params })}`
      : null,
    api,
    {
      refreshInterval: refreshMs,
      dedupingInterval: 1_000,
      shouldRetryOnError: (failure: Error) => !isMissing(failure),
      onErrorRetry: (_error, _key, _config, revalidate, { retryCount }) => {
        setTimeout(
          () => void revalidate({ retryCount }),
          Math.min(RETRY_MS * retryCount, SLOWEST_RETRY_MS),
        );
      },
    },
  );
  return {
    data,
    error,
    broken: Boolean(error && data),
    retry: () => void mutate(),
  };
}

const markers = {
  live: ["live", "Live"],
  closed: ["off", "Market closed"],
  broken: ["connecting", "Reconnecting"],
} as const;
export type MarketState = keyof typeof markers;

export function StateBadge({ state }: { state: MarketState }) {
  const [status, label] = markers[state];
  return (
    <span className="live-badge" data-status={status} role="status">
      <i aria-hidden />
      {label}
    </span>
  );
}

const priceFormats = new Map<string, Intl.NumberFormat>();
/** A price to `digits` places, or as many as it needs between two and four. */
export function priceText(value: number | null | undefined, digits?: number) {
  if (value == null) return "—";
  const key = String(digits);
  let format = priceFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits ?? 2,
      maximumFractionDigits: digits ?? 4,
    });
    priceFormats.set(key, format);
  }
  return format.format(value);
}

const sizeFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
export const sizeText = (value: number | null | undefined) =>
  value == null ? "—" : sizeFormat.format(value);
export const bpText = (value: number | null | undefined, digits = 1) =>
  value == null ? "—" : value.toFixed(digits);
export const signedBp = (value: number | null | undefined) => {
  if (value == null) return "—";
  const rounded = Math.round(value);
  return rounded > 0
    ? `+${rounded}`
    : rounded < 0
      ? `−${Math.abs(rounded)}`
      : "0";
};
export const yieldText = (value: number | null | undefined) =>
  value == null ? "—" : `${value.toFixed(2)}%`;
