"use client";

import { useMemo, useSyncExternalStore } from "react";
import useSWR from "swr";
import { useIbkr } from "@/components/options/trades-access";
import { api } from "@/components/shared";
import {
  type CoverageAnswer,
  coverageAnswerSchema,
  visibleFunctions,
} from "@/lib/coverage-types";
import { offersIbkrFunction } from "@/lib/ibkr";
import {
  ibkrFunctions,
  type SecurityFunction,
  securityFunctions,
} from "@/lib/terminal";

export type { SecurityFunction };

const storageKey = (ticker: string) => `stockwatcher:coverage:${ticker}`;
const unsubscribed = () => () => {};

/** What this browser last saw for a ticker, so its bar is right on first paint. */
function useStoredCoverage(ticker: string | undefined) {
  const raw = useSyncExternalStore(
    unsubscribed,
    () => {
      try {
        return ticker ? localStorage.getItem(storageKey(ticker)) : null;
      } catch {
        return null;
      }
    },
    () => null,
  );
  return useMemo(() => {
    if (!raw) return undefined;
    try {
      const parsed = coverageAnswerSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }, [raw]);
}

export function useCoverage(ticker: string | undefined) {
  const stored = useStoredCoverage(ticker);
  const { data } = useSWR<CoverageAnswer>(
    ticker ? `/api/coverage?${new URLSearchParams({ symbol: ticker })}` : null,
    api,
    {
      revalidateOnFocus: false,
      errorRetryCount: 2,
      dedupingInterval: 1_000,
      revalidateIfStale: false,
      refreshInterval: (latest) => (latest && !latest.complete ? 1_500 : 0),
      onSuccess: (answer) => {
        if (!ticker || !answer.complete) return;
        try {
          localStorage.setItem(storageKey(ticker), JSON.stringify(answer));
        } catch {
          // Private browsing or a full store: the server still remembers.
        }
      },
    },
  );
  // A partial answer never replaces a full one from an earlier visit.
  return data?.complete ? data : (stored ?? data);
}

export function FunctionBar({
  active,
  onSelect,
  ticker,
}: {
  active: SecurityFunction;
  onSelect: (fn: SecurityFunction) => void;
  ticker?: string;
}) {
  const coverage = useCoverage(ticker);
  const visible = new Set(visibleFunctions(ticker, coverage, active));
  const ibkr = useIbkr();
  if (ibkr && ticker)
    for (const { code } of ibkrFunctions)
      if (code === active || offersIbkrFunction(code, ticker))
        visible.add(code);
  return (
    <nav className="function-bar" aria-label="Security functions">
      {[...securityFunctions, ...ibkrFunctions].map((item, index) =>
        visible.has(item.code) ? (
          <button
            key={item.code}
            type="button"
            aria-current={item.code === active ? "page" : undefined}
            title={`${item.label}: ${item.detail}`}
            onClick={() => onSelect(item.code)}
          >
            <span className="fn-index">{index + 1})</span>
            <span className="fn-code">{item.code}</span>
            <span className="fn-label">{item.label}</span>
          </button>
        ) : null,
      )}
    </nav>
  );
}
