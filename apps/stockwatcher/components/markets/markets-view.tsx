"use client";

import type { ReactNode } from "react";
import type { DashboardState } from "@/lib/assistant-types";
import type { Workspace } from "@/lib/models";

export const marketTabs = [
  { code: "LIST", label: "Universe" },
  { code: "SECT", label: "Sectors" },
  { code: "MAP", label: "Map & compare" },
  { code: "OFLO", label: "Options flow" },
] as const;
export type MarketTab = (typeof marketTabs)[number]["code"];

/** `map` is the chart, heat map and compare stack the dashboard already builds. */
export function MarketsView({
  state,
  map,
}: {
  state: DashboardState;
  setTab: (tab: MarketTab) => void;
  workspace: Workspace;
  save: (update: (data: Workspace) => Workspace) => Promise<void>;
  select: (symbol: string) => void;
  notify: (text: string, error?: boolean) => void;
  refresh: boolean;
  map: ReactNode;
}) {
  return <div data-tab={state.fn}>{map}</div>;
}
