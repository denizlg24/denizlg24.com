"use client";

import { type ReactNode, useMemo } from "react";
import { Segment } from "@/components/alt/market";
import { LiveMarkets } from "@/components/ibkr/live-markets";
import { OptionsFlowBoard } from "@/components/options/options-view";
import { useIbkrAccess } from "@/components/options/trades-access";
import { Loading } from "@/components/shared";
import type { DashboardState } from "@/lib/assistant-types";
import type { Workspace } from "@/lib/models";
import { ibkrMarketTab, type MarketTab, marketTabs } from "@/lib/terminal";
import { applyUniverse } from "@/lib/universe";
import { EuropeanFunds } from "./funds-view";
import { UniverseGate, UniverseSource } from "./provenance";
import { SectorsView } from "./sectors-view";
import { UniverseBar } from "./universe-bar";
import { StockList, type StockListProps, useListState } from "./universe-list";
import {
  type SaveWorkspace,
  type UniverseData,
  useUniverse,
  useUniverseEditor,
} from "./use-universe";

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
  refresh,
  map,
}: {
  tab: MarketTab;
  setTab: (tab: MarketTab) => void;
  open: (state: DashboardState) => void;
  workspace: Workspace;
  save: SaveWorkspace;
  select: (symbol: string) => void;
  notify: (text: string, error?: boolean) => void;
  refresh: boolean;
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
      {tab === "MAP" ? map : null}
      {tab === "ETFS" ? <EuropeanFunds select={select} /> : null}
      {tab === "OFLO" ? <OptionsFlowBoard select={select} /> : null}
      {tab === "LIVE" ? ibkr === "live" ? <LiveMarkets /> : <Loading /> : null}
      {tab === "LIST" || tab === "SECT" ? (
        <UniverseTab
          tab={tab}
          workspace={workspace}
          refresh={refresh}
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
  workspace,
  refresh,
  list,
}: {
  tab: "LIST" | "SECT";
  workspace: Workspace;
  refresh: boolean;
  list: StockListProps;
}) {
  const state = useUniverse(refresh);
  return (
    <UniverseGate state={state}>
      {(data) => (
        <UniverseContent
          data={data}
          tab={tab}
          workspace={workspace}
          list={list}
        />
      )}
    </UniverseGate>
  );
}

function UniverseContent({
  data,
  tab,
  workspace,
  list,
}: {
  data: UniverseData;
  tab: "LIST" | "SECT";
  workspace: Workspace;
  list: StockListProps;
}) {
  const editor = useUniverseEditor(workspace, list.save, list.notify);
  const [view, setView] = useListState();
  const { filter } = editor;
  const rows = useMemo(
    () => applyUniverse(data.rows, filter),
    [data.rows, filter],
  );
  return (
    <>
      <UniverseBar editor={editor} data={data} matches={rows.length} />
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
        <SectorsView rows={rows} region={filter.region} {...list} />
      )}
      <UniverseSource data={data} />
    </>
  );
}
