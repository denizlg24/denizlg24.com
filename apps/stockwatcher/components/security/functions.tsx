"use client";

import useSWR from "swr";
import { api } from "@/components/shared";
import type { Coverage } from "@/lib/coverage-types";
import { type SecurityFunction, securityFunctions } from "@/lib/terminal";

export type { SecurityFunction };

export function useCoverage(ticker: string | undefined) {
  const { data } = useSWR<Coverage>(
    ticker ? `/api/coverage?${new URLSearchParams({ symbol: ticker })}` : null,
    api,
    { revalidateOnFocus: false, errorRetryCount: 0, dedupingInterval: 600_000 },
  );
  return data;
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
  return (
    <nav className="function-bar" aria-label="Security functions">
      {securityFunctions.map((item, index) =>
        coverage?.[item.code] === false && item.code !== active ? null : (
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
        ),
      )}
    </nav>
  );
}
