"use client";

import type { ReactNode } from "react";
import { Segment } from "@/components/alt/market";
import { LiveMarkets } from "@/components/ibkr/live-markets";
import { OptionsFlowBoard } from "@/components/options/options-view";
import { useIbkrAccess } from "@/components/options/trades-access";
import { Loading } from "@/components/shared";
import type { DashboardState } from "@/lib/assistant-types";
import type { Workspace } from "@/lib/models";
import { ibkrMarketTab, type MarketTab, marketTabs } from "@/lib/terminal";
import { ListedFunds } from "./funds-view";
import { UniverseGate, UniverseSource } from "./provenance";
import { SectorSource, SectorsView } from "./sectors-view";
import { StockList, type StockListProps, useListState } from "./universe-list";
import { UniverseControl, useScope } from "./universe-scope";
import type { SaveWorkspace } from "./use-universe";

const tabOptions = marketTabs.map((tab) => [tab.code, tab.label] as const);
const ibkrTabOptions = [
  ...tabOptions,
  [ibkrMarketTab.code, ibkrMarketTab.label] as const,
];

/** `map` is the chart, heat map and compare stack the dashboard already builds. */
export function MarketsView({
  tab,
  setTab,
  open,
  workspace,
  save,
  select,
  notify,
  map,
}: {
  tab: MarketTab;
  setTab: (tab: MarketTab) => void;
  open: (state: DashboardState) => void;
  workspace: Workspace;
  save: SaveWorkspace;
  select: (symbol: string) => void;
  notify: (text: string, error?: boolean) => void;
  map: ReactNode;
}) {
  const ibkr = useIbkrAccess();
  return (
    <div className="term-stack">
      <div className="term-toolbar scroll-tabs">
        <Segment
          label="Markets section"
          value={tab}
          onChange={setTab}
          options={ibkr === "live" ? ibkrTabOptions : tabOptions}
        />
      </div>
      {tab === "LIVE" ? null : <UniverseControl />}
      {tab === "MAP" ? map : null}
      {tab === "ETFS" ? <ListedFunds select={select} /> : null}
      {tab === "OFLO" ? <OptionsFlowBoard select={select} /> : null}
      {tab === "LIVE" ? ibkr === "live" ? <LiveMarkets /> : <Loading /> : null}
      {tab === "LIST" || tab === "SECT" ? (
        <UniverseTab
          tab={tab}
          list={{
            open,
            select,
            save,
            notify,
            watchlists: workspace.watchlists,
          }}
        />
      ) : null}
    </div>
  );
}

function UniverseTab({
  tab,
  list,
}: {
  tab: "LIST" | "SECT";
  list: StockListProps;
}) {
  const { state, editor, rows } = useScope();
  const [view, setView] = useListState();
  const board = (
    <UniverseGate state={state}>
      {(data) => (
        <>
          {tab === "LIST" ? (
            <StockList
              rows={rows}
              view={view}
              onView={setView}
              file="stock-universe"
              label="Stocks in this universe"
              {...list}
            />
          ) : (
            <SectorsView rows={rows} region={editor.filter.region} {...list} />
          )}
          <UniverseSource data={data} />
        </>
      )}
    </UniverseGate>
  );
  return tab === "SECT" ? <SectorSource>{board}</SectorSource> : board;
}
