"use client";

import { useMemo } from "react";
import { useQuotes } from "@/components/market-widgets";
import type { Quote, Workspace } from "@/lib/models";
import {
  activeToday,
  bookDay,
  mergePositions,
  type Position,
  positionsFor,
  quotedSymbols,
  recentCutoff,
  valuePosition,
} from "@/lib/portfolio";

export type HoldingRow = Position & {
  quote?: Quote;
  price: number | null;
  marketValue: number | null;
  unrealized: number | null;
  dayChange: number | null;
  dayPercent: number | null;
  weight: number | null;
};

export type CurrencyTotal = {
  currency: string;
  value: number;
  cost: number;
  day: number;
  dayBase: number;
  unrealized: number;
  unpriced: number;
  positions: number;
};

function bookPositions(workspace: Workspace, bookId?: string) {
  const books = bookId
    ? workspace.books.filter((book) => book.id === bookId)
    : workspace.books;
  const merged = new Map<string, Position>();
  for (const book of books) {
    const trades = workspace.trades.filter((trade) => trade.bookId === book.id);
    for (const position of positionsFor(trades)) {
      const key = `${position.symbol}:${position.currency}`;
      const current = merged.get(key);
      merged.set(key, current ? mergePositions(current, position) : position);
    }
  }
  return [...merged.values()];
}

export function useHoldings(
  workspace: Workspace,
  refresh: boolean,
  bookId?: string,
) {
  const computed = useMemo(() => {
    try {
      return { positions: bookPositions(workspace, bookId), error: undefined };
    } catch (cause) {
      return {
        positions: [] as Position[],
        error:
          cause instanceof Error
            ? cause
            : new Error("The transaction ledger could not be valued."),
      };
    }
  }, [workspace, bookId]);
  const symbols = useMemo(
    () => quotedSymbols(computed.positions, recentCutoff()),
    [computed.positions],
  );
  const quotes = useQuotes(symbols, refresh);
  const { rows, totals } = useMemo(() => {
    const bySymbol = new Map(
      quotes.data?.quotes.map((quote) => [quote.symbol, quote]),
    );
    const day = bookDay(
      computed.positions.map((position) => bySymbol.get(position.symbol)),
    );
    const valued = computed.positions.flatMap((position) => {
      const quote = bySymbol.get(position.symbol);
      return activeToday(position, quote, day)
        ? [{ ...position, ...valuePosition(position, quote, day), quote }]
        : [];
    });
    const totals = new Map<string, CurrencyTotal>();
    for (const row of valued) {
      const total = totals.get(row.currency) ?? {
        currency: row.currency,
        value: 0,
        cost: 0,
        day: 0,
        dayBase: 0,
        unrealized: 0,
        unpriced: 0,
        positions: 0,
      };
      if (row.dayChange != null) {
        total.day += row.dayChange;
        total.dayBase += row.dayBase ?? 0;
      }
      totals.set(row.currency, total);
      if (row.quantity <= 0) continue;
      total.positions += 1;
      total.cost += row.cost;
      if (row.marketValue == null) total.unpriced += 1;
      else total.value += row.marketValue;
      total.unrealized += row.unrealized ?? 0;
    }
    const rows: HoldingRow[] = valued
      .filter((row) => row.quantity > 0)
      .map((row) => {
        const total = totals.get(row.currency);
        return {
          ...row,
          weight:
            row.marketValue != null && total?.value
              ? (row.marketValue / total.value) * 100
              : null,
        };
      })
      .toSorted((a, b) => (b.marketValue ?? -1) - (a.marketValue ?? -1));
    return {
      rows,
      totals: [...totals.values()].toSorted((a, b) => b.value - a.value),
    };
  }, [computed.positions, quotes.data]);
  return {
    rows,
    totals,
    ledgerError: computed.error,
    quotes,
    loading: quotes.isLoading,
  };
}

export const firstWatchlist = (workspace: Workspace, id?: string) =>
  workspace.watchlists.find((list) => list.id === id) ??
  workspace.watchlists[0];
