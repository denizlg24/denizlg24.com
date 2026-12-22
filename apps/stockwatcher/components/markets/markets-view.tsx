"use client";

import { type ReactNode, useMemo } from "react";
import { Segment } from "@/components/alt/market";
import { OptionsFlowBoard } from "@/components/options/options-view";
import type { DashboardState } from "@/lib/assistant-types";
import type { Workspace } from "@/lib/models";
import { type MarketTab, marketTabs } from "@/lib/terminal";
import { applyUniverse } from "@/lib/universe";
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
  return (
    <div className="term-stack">
      <div className="term-toolbar">
        <Segment
          label="Markets section"
          value={tab}
          onChange={setTab}
          options={tabOptions}
        />
      </div>
      {tab === "MAP" ? map : null}
      {tab === "OFLO" ? <OptionsFlowBoard select={select} /> : null}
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
        <SectorsView rows={rows} {...list} />
      )}
      <UniverseSource data={data} />
    </>
  );
}
