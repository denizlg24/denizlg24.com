"use client";

import { createContext, type ReactNode, useContext } from "react";
import useSWRImmutable from "swr/immutable";
import { api } from "@/components/shared";
import type { AltResult } from "@/lib/alt/types";
import type { TradeSources } from "@/lib/option-trades";

const Access = createContext(false);

/** Whether this account may see licensed option trades; the server checks again. */
export function OptionTradesAccess({
  allowed,
  children,
}: {
  allowed: boolean;
  children: ReactNode;
}) {
  return <Access value={allowed}>{children}</Access>;
}
export const useTradesAccess = () => useContext(Access);

const useSources = () =>
  useSWRImmutable<AltResult<TradeSources>>(
    useTradesAccess() ? "/api/options/trades?view=sources" : null,
    api,
  );

/** Whether trades of whole tickers can be shown; single contracts need less. */
export function useTickerTrades() {
  const { data } = useSources();
  return data?.data.tickers ?? false;
}

/**
 * Whether the owner's IBKR feeds can be shown. "pending" lasts until the relay
 * says, so a link to one of their screens does not open its fallback first.
 */
export function useIbkrAccess(): "live" | "pending" | "none" {
  const allowed = useTradesAccess();
  const { data, error } = useSources();
  if (data) return data.data.live ? "live" : "none";
  return allowed && !error ? "pending" : "none";
}
export const useIbkr = () => useIbkrAccess() === "live";
