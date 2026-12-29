"use client";

import { createContext, type ReactNode, useContext, useMemo } from "react";
import useSWR from "swr";
import { api } from "@/components/shared";
import { fundCriteria } from "@/lib/fund-filter";
import { applyFunds } from "@/lib/funds";
import type { Workspace } from "@/lib/models";
import {
  applyUniverse,
  type FundSymbols,
  type StockRow,
  tickerKey,
  universeMembers,
} from "@/lib/universe";
import { UniverseBar } from "./universe-bar";
import { useFunds } from "./use-funds";
import {
  remembered,
  type SaveWorkspace,
  useUniverse,
  useUniverseEditor,
} from "./use-universe";

const noFunds: FundSymbols = { us: [], europe: [] };
const noRows: StockRow[] = [];
const useEverything = remembered(false);

/**
 * The one universe every view reads, with the user's unsaved edits on top.
 * `active` keeps views that list no stocks from loading it.
 */
export function useUniverseScope({
  workspace,
  save,
  notify,
  refresh,
  active,
}: {
  workspace: Workspace;
  save: SaveWorkspace;
  notify: (text: string, error?: boolean) => void;
  refresh: boolean;
  active: boolean;
}) {
  const state = useUniverse(refresh, active);
  const editor = useUniverseEditor(workspace, save, notify);
  const funds = useSWR<FundSymbols>(
    active ? "/api/funds?symbols=1" : null,
    api,
    {
      revalidateOnFocus: false,
      dedupingInterval: 10 * 60_000,
      refreshInterval: (latest) =>
        latest?.us.length && latest.europe.length ? 0 : 60_000,
    },
  );
  const { etf, region, funds: keepsFunds } = editor.filter;
  const chosen = active && keepsFunds && fundCriteria(etf).length > 0;
  const { rows: listed } = useFunds(region, chosen);
  const picked = useMemo((): FundSymbols | null => {
    if (!chosen || !listed.length) return null;
    const symbols = applyFunds(listed, etf).flatMap((row) =>
      row.listings.map((listing) => listing.symbol),
    );
    return { us: symbols, europe: symbols };
  }, [chosen, listed, etf]);
  const [everything, setEverything] = useEverything();
  const all = state.data?.rows;
  const { filter } = editor;
  const rows = useMemo(
    () => (all ? applyUniverse(all, filter) : noRows),
    [all, filter],
  );
  // A fund list that is missing answers empty: hiding by it would drop every ETF.
  const listedFunds =
    funds.data &&
    (region === "europe" || funds.data.us.length) &&
    (region === "us" || funds.data.europe.length)
      ? funds.data
      : null;
  const settled = !keepsFunds ? noFunds : chosen ? picked : listedFunds;
  const members = useMemo(
    () => (all && settled ? universeMembers(all, filter, settled) : null),
    [all, filter, settled],
  );
  return { state, editor, rows, members, everything, setEverything };
}
export type UniverseScope = ReturnType<typeof useUniverseScope>;

const ScopeContext = createContext<UniverseScope | null>(null);

export function UniverseProvider({
  value,
  children,
}: {
  value: UniverseScope;
  children: ReactNode;
}) {
  return <ScopeContext value={value}>{children}</ScopeContext>;
}

export function useScope() {
  const scope = useContext(ScopeContext);
  if (!scope) throw new Error("useScope needs a UniverseProvider above it.");
  const { members, everything } = scope;
  const limited = members !== null && !everything;
  const has = (symbol: string | null | undefined) =>
    !limited || (symbol != null && members.has(tickerKey(symbol)));
  return {
    ...scope,
    limited,
    has,
    /** The rows whose ticker is in the universe; all of them until it is known. */
    pick: <T,>(rows: T[], symbol: (row: T) => string | null | undefined) =>
      limited ? rows.filter((row) => has(symbol(row))) : rows,
  };
}

/** How much of a board the universe leaves, and the way around it. */
export function ScopeNote({
  shown,
  total,
  noun = "rows",
}: {
  shown: number;
  total: number;
  noun?: string;
}) {
  const { members, everything, setEverything, editor } = useScope();
  if (!members || (!everything && shown === total)) return null;
  return (
    <p className="scope-note">
      {everything
        ? `Every stock, not only ${editor.active.name}`
        : `${shown} of ${total} ${noun} are in ${editor.active.name}${editor.dirty ? " (edited)" : ""}`}
      <button
        type="button"
        className="chip"
        onClick={() => setEverything(!everything)}
      >
        {everything ? "Only my universe" : "Show all"}
      </button>
    </p>
  );
}

/** The universe control above every view that lists stocks. */
export function UniverseControl({ compact }: { compact?: boolean }) {
  const { state, editor, rows } = useScope();
  if (state.data)
    return (
      <UniverseBar
        editor={editor}
        data={state.data}
        matches={rows.length}
        compact={compact}
      />
    );
  return state.building ? (
    <p className="scope-note" role="status">
      The stock universe is still being built. Until then every stock is shown.
    </p>
  ) : null;
}
