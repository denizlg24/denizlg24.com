"use client";

import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { describeRule } from "@/lib/alerts";
import {
  type AssistantResult,
  type DashboardState,
  dashboardFromHash,
  dashboardFromResult,
  dashboardLink,
} from "@/lib/assistant-types";
import { hasNews, latestRelease } from "@/lib/changelog";
import type { WorkspaceRecord } from "@/lib/db";
import type {
  ChartPreferences,
  ChartRequest,
  ChartTemplate,
  Drawing,
} from "@/lib/models";
import { encodeOverlay } from "@/lib/overlay";
import {
  type Command,
  functionKeys,
  ibkrFunctions,
  ibkrMarketTab,
  type MarketTab,
  type MonitorFunction,
  marketTabs,
  monitorFunctions,
  parseCommand,
  type SecurityFunction,
  securityFunctions,
  type TradeTicket,
  universeMonitors,
} from "@/lib/terminal";
import type { Universe } from "@/lib/universes";
import { pruneWatchPositions } from "@/lib/watch-performance";
import type { AlertDraft } from "./alerts/alert-editor";
import { useAlertAnnouncer } from "./alerts/browser-alerts";
import { useChannels } from "./alerts/use-channels";
import {
  type AlertProposal,
  type AssistantContext,
  type AssistantHandle,
  type AssistantMode,
  AssistantPanel,
} from "./assistant/assistant-panel";
import { DockResizer } from "./assistant/dock-resizer";
import { useDockWidth } from "./assistant/dock-width";
import { Desk } from "./desk/desk";
import { DeskSetup } from "./desk/setup";
import { FearGreedPanel } from "./fear-greed";
import type { Save } from "./forms";
import { useLiveStatus } from "./live-quotes";
import { ChartPanel, MarketMap } from "./market-widgets";
import {
  UniverseControl,
  UniverseProvider,
  useUniverseScope,
} from "./markets/universe-scope";
import { useIbkrAccess } from "./options/trades-access";
import type { ResearchTab } from "./research";
import { api, Loading } from "./shared";
import { CommandHelp } from "./shell/command-line";
import { useHash, useMediaQuery, useStoredFlag } from "./shell/hooks";
import { LegacyAssistant } from "./shell/legacy-assistant";
import { homeView, type View, viewFromHash, viewLabel } from "./shell/nav";
import { PanelTabs } from "./shell/panel-tabs";
import { SearchDialog } from "./shell/search-dialog";
import { type Account, Settings } from "./shell/settings";
import { Sidebar } from "./shell/sidebar";
import { TickerEditor } from "./shell/ticker-editor";
import { TickerStrip } from "./shell/ticker-strip";
import { Topbar } from "./shell/topbar";
import { AddSymbolDialog, ListEditor } from "./watchlists";

const ComparePanel = dynamic(() => import("./comparison"), {
  ssr: false,
  loading: () => <Loading />,
});
const MarketsView = dynamic(
  () => import("./markets/markets-view").then((mod) => mod.MarketsView),
  { loading: () => <Loading /> },
);
const Portfolio = dynamic(
  () => import("./portfolio").then((module) => module.Portfolio),
  { loading: () => <Loading /> },
);
const Research = dynamic(
  () => import("./research").then((module) => module.Research),
  { loading: () => <Loading /> },
);
const Watchlists = dynamic(
  () => import("./watchlists").then((module) => module.Watchlists),
  { loading: () => <Loading /> },
);
const AlertEditor = dynamic(
  () => import("./alerts/alert-editor").then((module) => module.AlertEditor),
  { ssr: false },
);
const Alerts = dynamic(
  () => import("./alerts").then((module) => module.Alerts),
  { loading: () => <Loading /> },
);
const ReportsLibrary = dynamic(
  () => import("./reports/library").then((module) => module.ReportsLibrary),
  { loading: () => <Loading /> },
);
const SecurityView = dynamic(
  () =>
    import("./security/security-view").then((module) => module.SecurityView),
  { loading: () => <Loading /> },
);
const OverlayView = dynamic(
  () => import("./overlay/overlay-view").then((module) => module.OverlayView),
  { loading: () => <Loading /> },
);
const CommoditiesView = dynamic(
  () =>
    import("./commodities/commodities-view").then(
      (module) => module.CommoditiesView,
    ),
  { loading: () => <Loading /> },
);
const BondsView = dynamic(
  () => import("./bonds/bonds-view").then((module) => module.BondsView),
  { loading: () => <Loading /> },
);
const ChangelogDialog = dynamic(
  () =>
    import("./changelog/changelog-dialog").then(
      (module) => module.ChangelogDialog,
    ),
  { ssr: false },
);
const Monitor = dynamic(
  () => import("./security/monitor").then((module) => module.Monitor),
  { loading: () => <Loading /> },
);
const MemoryPanel = dynamic(
  () => import("./assistant/memory-panel").then((module) => module.MemoryPanel),
  { loading: () => <Loading /> },
);
const DocumentsPanel = dynamic(
  () =>
    import("./assistant/documents-panel").then(
      (module) => module.DocumentsPanel,
    ),
  { loading: () => <Loading /> },
);

/** The universe's largest companies on the heat map. */
const MAP_SIZE = 80;
const mobileQuery = "(max-width: 980px)";
const securityFn = (value?: string): SecurityFunction =>
  [...securityFunctions, ...ibkrFunctions].find((item) => item.code === value)
    ?.code ?? "GP";
const monitorFn = (value?: string): MonitorFunction =>
  monitorFunctions.find((item) => item.code === value)?.code ?? "MOST";

export function Dashboard({
  initial,
  account,
  monitoring,
  aiEnabled,
}: {
  initial: WorkspaceRecord;
  account: Account;
  monitoring: boolean;
  aiEnabled: boolean;
}) {
  const { data: record = initial, mutate } = useSWR<WorkspaceRecord>(
    "/api/workspace",
    api,
    { fallbackData: initial, refreshInterval: 45_000 },
  );
  const workspace = record.data;
  const hash = useHash();
  const setup = !workspace.deskSetup && (!account.demo || hash === "setup");
  const [startedInSetup] = useState(setup);
  const view = viewFromHash(hash) ?? homeView(workspace.settings.home);
  const explicit = dashboardFromHash(hash);
  const recent = workspace.dashboard;
  const viewState = explicit ?? (recent?.view === view ? recent : undefined);
  const ticker = viewState?.ticker ?? viewState?.symbols?.[0] ?? "^GSPC";
  const custom = viewState?.symbols ?? [];
  const universe = viewState?.universe;
  const tab = viewState?.researchTab ?? "company";
  const cik = viewState?.cik ?? "1067983";
  const since = viewState?.since;
  const marketState: DashboardState = {
    ...viewState,
    view: "markets",
    ticker,
    universe,
    symbols: viewState?.symbols,
  };
  const ibkr = useIbkrAccess();
  // A state that names stocks, a group or a start date asks for the map view.
  const marketTab: MarketTab =
    [...marketTabs, ...(ibkr === "none" ? [] : [ibkrMarketTab])].find(
      (item) => item.code === viewState?.fn,
    )?.code ??
    (viewState?.symbols ||
    viewState?.universe ||
    viewState?.ticker ||
    viewState?.since
      ? "MAP"
      : "LIST");
  const onMap = view === "markets" && marketTab === "MAP";
  const refresh = workspace.settings.refresh;

  const [watchlist, setWatchlist] = useState(
    initial.data.watchlists[0]?.id ?? "",
  );
  const [search, setSearch] = useState<string | null>(null);
  const [ticket, setTicket] = useState<TradeTicket | null>(null);
  const [tickerEditing, setTickerEditing] = useState(false);
  const [help, setHelp] = useState(false);
  const liveStatus = useLiveStatus();
  const [modal, setModal] = useState<"symbol" | "list" | null>(null);
  const [chartRequest, setChartRequest] = useState<ChartRequest>();
  const [proposed, setProposed] = useState<AlertProposal | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [aiDown, setAiDown] = useState(false);
  const [docked, setDocked] = useStoredFlag("stockwatcher.assistant", true);
  const [sheet, setSheet] = useState(false);
  const mobile = useMediaQuery(mobileQuery);
  const assistantOpen = mobile ? sheet : docked;
  const useAI = aiEnabled && !aiDown;
  const [fullPreferred, setFullPreferred] = useStoredFlag(
    "stockwatcher.assistant.full",
    false,
  );
  const assistantMode: AssistantMode =
    mobile || fullPreferred ? "full" : "docked";
  const fullScreen = useAI && assistantOpen && assistantMode === "full";
  const dock = useDockWidth();
  const changeMode = useCallback(
    (next: AssistantMode) => setFullPreferred(next === "full"),
    [setFullPreferred],
  );
  const assistant = useRef<AssistantHandle>(null);
  const main = useRef<HTMLElement>(null);

  const notify = useCallback(
    (text: string, error = false) => setNotice({ text, error }),
    [],
  );
  const triggered = workspace.alerts.filter(
    (item) => !item.enabled && item.lastTriggered,
  ).length;
  const shortlist = workspace.watchlists[0];
  const watched = shortlist?.symbols.includes(ticker) ?? false;

  const save: Save = useCallback(
    async (update) => {
      try {
        await mutate(
          async (current = initial) =>
            api<WorkspaceRecord>("/api/workspace", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                revision: current.revision,
                data: update(current.data),
              }),
            }),
          { revalidate: false, throwOnError: true },
        );
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "status" in error &&
          error.status === 409
        )
          await mutate();
        throw error;
      }
    },
    [initial, mutate],
  );

  const monitor = monitorFn(viewState?.fn);
  const scope = useUniverseScope({
    workspace,
    save,
    notify,
    refresh,
    active:
      view === "desk" ||
      view === "markets" ||
      (view === "monitor" && universeMonitors.includes(monitor)),
  });
  const mapsUniverse = !universe && !viewState?.symbols;
  const largest = useMemo(
    () =>
      scope.state.data
        ? [...scope.rows]
            .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
            .slice(0, MAP_SIZE)
            .map((row) => row.symbol)
        : null,
    [scope.state.data, scope.rows],
  );

  const toTop = () => main.current?.scrollTo({ top: 0, behavior: "instant" });
  const link = useCallback((state: DashboardState) => {
    const next = dashboardLink(state);
    if (window.location.hash !== next) window.location.hash = next;
    main.current?.scrollTo({ top: 0, behavior: "instant" });
  }, []);
  const remember = useCallback(
    (state: DashboardState) =>
      void save((next) => ({ ...next, dashboard: state })).catch(
        (error: Error) => notify(error.message, true),
      ),
    [save, notify],
  );
  function go(destination: View) {
    setNavOpen(false);
    if (window.location.hash.slice(1) !== destination)
      window.location.hash = destination;
    toTop();
  }
  function choose(symbol: string) {
    link(
      onMap
        ? { ...marketState, ticker: symbol }
        : {
            view: "security",
            ticker: symbol,
            fn: view === "security" ? securityFn(viewState?.fn) : "GP",
          },
    );
  }
  const savePreferences = useCallback(
    async (chart: ChartPreferences) => {
      try {
        await save((next) => ({
          ...next,
          settings: { ...next.settings, chart },
        }));
        notify("Chart defaults saved.");
      } catch (error) {
        notify((error as Error).message, true);
      }
    },
    [save, notify],
  );
  const saveDrawings = useCallback(
    (symbol: string, next: Drawing[]) =>
      save((current) => ({
        ...current,
        drawings: [
          ...current.drawings.filter((item) => item.symbol !== symbol),
          ...next,
        ].slice(-600),
      })).catch((error: Error) => {
        notify(error.message, true);
        throw error;
      }),
    [save, notify],
  );
  const [alertDraft, setAlertDraft] = useState<AlertDraft | null>(null);
  const { data: alertChannels } = useChannels();
  const createAlert = useCallback(
    (symbol: string, target: number, direction: "above" | "below") =>
      setAlertDraft({ symbol, target, direction, metric: "price" }),
    [],
  );
  useAlertAnnouncer(workspace.alertLog, notify);
  const saveTemplates = useCallback(
    (chartTemplates: ChartTemplate[]) =>
      void save((current) => ({ ...current, chartTemplates })).catch(
        (error: Error) => notify(error.message, true),
      ),
    [save, notify],
  );
  const runCommandRef = useRef<(command: Command) => void>(() => undefined);
  const touring = useRef(false);
  const workspaceRef = useRef(workspace);
  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);
  const beginTour = useCallback(() => {
    if (touring.current) return;
    touring.current = true;
    setHelp(false);
    setNavOpen(false);
    void import("./shell/tour").then(({ startTour }) =>
      startTour(() => {
        touring.current = false;
        if (!workspaceRef.current.tourSeen)
          void save((current) => ({
            ...current,
            tourSeen: true,
            changelogSeen: latestRelease,
          })).catch(() => undefined);
      }),
    );
  }, [save]);
  useEffect(() => {
    if (setup || workspace.tourSeen || navigator.webdriver) return;
    const timer = setTimeout(beginTour, 900);
    return () => clearTimeout(timer);
    // Only on first load: later workspace refreshes must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [changelog, setChangelog] = useState(false);
  const closeChangelog = () => {
    setChangelog(false);
    if (workspace.changelogSeen !== latestRelease)
      void save((current) => ({
        ...current,
        changelogSeen: latestRelease,
      })).catch(() => undefined);
  };
  const openChangelog = () => {
    setHelp(false);
    setNavOpen(false);
    setChangelog(true);
  };
  useEffect(() => {
    if (setup || !hasNews(workspace) || navigator.webdriver) return;
    const timer = setTimeout(() => setChangelog(true), 900);
    return () => clearTimeout(timer);
    // Only on first load, like the tour.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function runCommand(command: Command) {
    setNavOpen(false);
    if (command.kind === "help") setHelp(true);
    else if (command.kind === "tour") beginTour();
    else if (command.kind === "changelog") openChangelog();
    else if (command.kind === "search") setSearch(command.query);
    else if (command.kind === "view") go(command.view);
    else if (command.kind === "trade") {
      setTicket(command.ticket);
      if (view !== "portfolio") go("portfolio");
    } else if (command.kind === "portfolio")
      link({ view: "portfolio", portfolioTab: command.tab });
    else if (command.kind === "market")
      link({
        ...(view === "markets" ? viewState : undefined),
        view: "markets",
        fn: command.tab,
      });
    else if (command.kind === "monitor")
      link({ view: "monitor", fn: command.fn, symbols: command.symbols });
    else if (command.kind === "overlay")
      link({
        view: "overlay",
        spec: command.series.length
          ? encodeOverlay(
              command.series.map((expr, index) => ({
                expr,
                axis: index === 0 ? "left" : "right",
                mode: command.series.length > 2 ? "rebased" : "price",
                invert: false,
                studies: [],
              })),
            )
          : viewState?.spec,
        period: viewState?.period,
      });
    else
      openView({
        view: "security",
        ticker: command.ticker,
        fn: command.fn,
      });
  }

  const openAssistant = useCallback(() => {
    setNavOpen(false);
    if (window.matchMedia(mobileQuery).matches) setSheet(true);
    else setDocked(true);
    requestAnimationFrame(() => assistant.current?.focus());
  }, [setDocked]);
  const closeAssistant = useCallback(() => {
    setSheet(false);
    if (!window.matchMedia(mobileQuery).matches) setDocked(false);
  }, [setDocked]);
  const toggleAssistant = useCallback(() => {
    if (assistantOpen) closeAssistant();
    else openAssistant();
  }, [assistantOpen, closeAssistant, openAssistant]);

  useEffect(() => {
    document.documentElement.dataset.theme = workspace.settings.theme;
  }, [workspace.settings.theme]);
  useEffect(() => {
    void fetch("/auth/renew", { method: "POST" }).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (setup) return;
    function shortcut(event: KeyboardEvent) {
      const fkey = functionKeys.find((item) => item.key === event.key);
      if (fkey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        const command = parseCommand(fkey.command);
        if (command) runCommandRef.current(command);
        return;
      }
      const target = event.target;
      const typing =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.key === "?" && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        setHelp(true);
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "j") {
        event.preventDefault();
        toggleAssistant();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [toggleAssistant, setup]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 5500);
    return () => clearTimeout(timer);
  }, [notice]);

  function toggleWatch() {
    if (!shortlist) {
      void save((next) => ({
        ...next,
        watchlists: [
          ...next.watchlists,
          { id: crypto.randomUUID(), name: "My watchlist", symbols: [ticker] },
        ],
      }))
        .then(() => notify(`${ticker} added to My watchlist.`))
        .catch((error: Error) => notify(error.message, true));
      return;
    }
    void save((next) => ({
      ...next,
      watchlists: next.watchlists.map((item) =>
        item.id === shortlist.id
          ? pruneWatchPositions({
              ...item,
              symbols: watched
                ? item.symbols.filter((symbol) => symbol !== ticker)
                : [...new Set([...item.symbols, ticker])],
            })
          : item,
      ),
    }))
      .then(() =>
        notify(
          watched
            ? `${ticker} removed from ${shortlist.name}.`
            : `${ticker} added to ${shortlist.name}.`,
        ),
      )
      .catch((error: Error) => notify(error.message, true));
  }

  function openRequest(result: AssistantResult) {
    const state = dashboardFromResult(result);
    if (!state) return;
    if (result.alert) setProposed(result.alert);
    setSheet(false);
    link(state);
    remember(state);
  }
  const chartRequestDone = useCallback(() => setChartRequest(undefined), []);
  const openView = useCallback(
    ({ chart, ...state }: DashboardState & { chart?: ChartRequest }) => {
      setSheet(false);
      setChartRequest(state.view === "security" ? chart : undefined);
      link(state);
      remember(state);
    },
    [link, remember],
  );
  const proposeAlert = useCallback(
    (proposal: AlertProposal) => {
      setProposed(proposal);
      setSheet(false);
      link({ view: "alerts", ticker: proposal.symbol });
    },
    [link],
  );
  const deskChanged = useCallback(() => void mutate(), [mutate]);
  const unavailable = useCallback(() => setAiDown(true), []);
  const ask = useCallback(
    (prompt: string) => {
      openAssistant();
      assistant.current?.send(prompt);
    },
    [openAssistant],
  );
  const openThread = useCallback(
    (id: string) => {
      openAssistant();
      assistant.current?.openThread?.(id);
    },
    [openAssistant],
  );
  useEffect(() => {
    if (setup) return;
    const params = new URLSearchParams(window.location.search);
    const thread = params.get("thread");
    if (!thread) return;
    params.delete("thread");
    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
    openThread(thread);
  }, [openThread, setup]);

  useEffect(() => {
    runCommandRef.current = runCommand;
  });

  const currentDashboard =
    view === "markets"
      ? onMap
        ? marketState
        : { view: "markets" as const, fn: marketTab }
      : view === "security"
        ? { view: "security" as const, ticker, fn: securityFn(viewState?.fn) }
        : view === "overlay"
          ? {
              view: "overlay" as const,
              spec: viewState?.spec,
              period: viewState?.period,
            }
          : view === "desk" ||
              view === "memory" ||
              view === "settings" ||
              view === "reports"
            ? undefined
            : (viewState ?? { view, ticker });
  const context: AssistantContext = {
    view,
    dashboard: currentDashboard,
    ticker:
      currentDashboard && (view !== "markets" || onMap) ? ticker : undefined,
  };

  if (setup)
    return (
      <UniverseProvider value={scope}>
        <DeskSetup
          workspace={workspace}
          save={save}
          ai={useAI && !account.demo}
          open={() => {
            setFullPreferred(false);
            go("desk");
          }}
        />
      </UniverseProvider>
    );
  return (
    <UniverseProvider value={scope}>
      <div
        className="app-shell"
        data-dock={docked ? "open" : "closed"}
        data-sheet={sheet ? "open" : "closed"}
        data-assistant-full={fullScreen || undefined}
        style={
          dock.custom && dock.width !== null
            ? { "--dock": `${dock.width}px` }
            : undefined
        }
      >
        <a
          href="#workspace-main"
          className="skip-link"
          onClick={(event) => {
            event.preventDefault();
            main.current?.focus();
          }}
        >
          Skip to workspace
        </a>
        <Topbar
          inert={fullScreen}
          account={account}
          navOpen={navOpen}
          onMenu={() => setNavOpen(!navOpen)}
          onHome={() => go("desk")}
          onSettings={() => go("settings")}
          onMemory={() => go("memory")}
          security={
            view === "security" || onMap || view === "research"
              ? ticker
              : undefined
          }
          onCommand={runCommand}
        />
        <TickerStrip
          inert={fullScreen}
          symbols={workspace.settings.ticker}
          selected={onMap || view === "security" ? ticker : ""}
          refresh={refresh}
          onSymbol={choose}
          onEdit={() => setTickerEditing(true)}
        />
        <Sidebar
          inert={fullScreen}
          view={view === "security" ? "markets" : view}
          open={navOpen}
          badges={{ alerts: triggered }}
          go={go}
          close={() => setNavOpen(false)}
          assistant={{ active: assistantOpen, toggle: toggleAssistant }}
          accountLinks={!account.demo}
        />
        <main
          className="shell-main"
          id="workspace-main"
          ref={main}
          tabIndex={-1}
          inert={fullScreen}
        >
          <div className="shell-content">
            <PanelTabs hash={hash} />
            <header className="view-header">
              <h1>
                {view === "security"
                  ? `${ticker} ${securityFn(viewState?.fn)}`
                  : view === "monitor"
                    ? monitor
                    : view === "overlay"
                      ? "G · Overlay"
                      : viewLabel(view)}
              </h1>
              {onMap || view === "security" ? (
                <span className="meta">
                  {liveStatus === "live"
                    ? "Streaming quotes · history from Yahoo Finance"
                    : "Exchange-delayed quotes · Yahoo Finance"}
                </span>
              ) : null}
            </header>
            {view === "desk" ? <UniverseControl compact /> : null}
            {view === "monitor" && universeMonitors.includes(monitor) ? (
              <UniverseControl />
            ) : null}
            {view === "desk" ? (
              <Desk
                workspace={workspace}
                save={save}
                refresh={refresh}
                aiEnabled={useAI}
                manualBrief={startedInSetup}
                onOpenSymbol={choose}
                onOpenView={openView}
                onAsk={ask}
              />
            ) : null}
            {view === "markets" ? (
              <MarketsView
                tab={marketTab}
                setTab={(fn) => link({ ...viewState, view: "markets", fn })}
                open={link}
                workspace={workspace}
                save={save}
                select={(symbol) =>
                  link({ view: "security", ticker: symbol, fn: "GP" })
                }
                notify={notify}
                map={
                  <div className="stack-layout">
                    {viewState?.symbols?.length === 0 && !universe ? null : (
                      <ChartPanel
                        key={ticker}
                        ticker={ticker}
                        refresh={refresh}
                        watch={watched}
                        onWatch={toggleWatch}
                        onResearch={() =>
                          link({
                            view: "research",
                            ticker,
                            researchTab: "company",
                          })
                        }
                        onFunction={(fn) =>
                          link({ view: "security", ticker, fn })
                        }
                        preferences={workspace.settings.chart}
                        savePreferences={savePreferences}
                        since={since}
                        clearSince={() =>
                          link({ ...marketState, since: undefined })
                        }
                        drawings={workspace.drawings}
                        saveDrawings={saveDrawings}
                        alerts={workspace.alerts}
                        createAlert={createAlert}
                        templates={workspace.chartTemplates}
                        saveTemplates={saveTemplates}
                      />
                    )}
                    <MarketMap
                      universe={universe}
                      mine={
                        mapsUniverse
                          ? {
                              name: scope.editor.active.name,
                              symbols: largest,
                              error: scope.state.building
                                ? undefined
                                : scope.state.error,
                              retry: scope.state.retry,
                            }
                          : undefined
                      }
                      setUniverse={(next?: Universe) =>
                        link({ view: "markets", ticker, universe: next, since })
                      }
                      custom={custom}
                      excluded={viewState?.excluded}
                      since={since}
                      select={choose}
                      refresh={refresh}
                    />
                    <FearGreedPanel refresh={refresh} />
                    <ComparePanel
                      key={custom.length > 1 ? custom.join(",") : "empty"}
                      symbols={custom.slice(0, 6)}
                      apply={(symbols) =>
                        link({
                          view: "markets",
                          ticker: symbols[0],
                          symbols,
                          since,
                        })
                      }
                      since={since}
                    />
                  </div>
                }
              />
            ) : null}
            {view === "security" ? (
              <SecurityView
                ticker={ticker}
                fn={securityFn(viewState?.fn)}
                chartRequest={chartRequest}
                onChartRequest={chartRequestDone}
                setFn={(fn) => link({ view: "security", ticker, fn })}
                refresh={refresh}
                preferences={workspace.settings.chart}
                savePreferences={savePreferences}
                watch={watched}
                onWatch={toggleWatch}
                onResearch={() =>
                  link({ view: "research", ticker, researchTab: "company" })
                }
                select={(symbol) =>
                  link({ view: "security", ticker: symbol, fn: "GP" })
                }
                openFunction={(symbol, fn) =>
                  link({ view: "security", ticker: symbol, fn })
                }
                drawings={workspace.drawings}
                saveDrawings={saveDrawings}
                alerts={workspace.alerts}
                createAlert={createAlert}
                templates={workspace.chartTemplates}
                saveTemplates={saveTemplates}
                relations={workspace.relations}
                saveRelations={(relations) =>
                  void save((current) => ({ ...current, relations })).catch(
                    (error: Error) => notify(error.message, true),
                  )
                }
                beta={workspace.settings.beta}
                saveBeta={(beta) =>
                  save((current) => ({
                    ...current,
                    settings: { ...current.settings, beta },
                  })).then(
                    () => notify("Beta study saved."),
                    (error: Error) => notify(error.message, true),
                  )
                }
                hiddenLinks={workspace.hiddenLinks}
                saveHiddenLinks={(hiddenLinks) =>
                  void save((current) => ({ ...current, hiddenLinks })).catch(
                    (error: Error) => notify(error.message, true),
                  )
                }
              />
            ) : null}
            {view === "monitor" ? (
              <Monitor
                fn={monitor}
                setFn={(fn) => link({ view: "monitor", fn })}
                select={(symbol) =>
                  link({ view: "security", ticker: symbol, fn: "GP" })
                }
                refresh={refresh}
                symbols={viewState?.symbols}
                correlate={(symbols) =>
                  link({ view: "monitor", fn: "CORR", symbols })
                }
                overlay={(symbols) =>
                  runCommand({ kind: "overlay", series: symbols })
                }
                screens={workspace.screens}
                screener={{
                  universe: {
                    name: scope.editor.active.name,
                    filter: scope.editor.filter,
                  },
                  list: {
                    open: link,
                    select: (symbol) =>
                      link({ view: "security", ticker: symbol, fn: "GP" }),
                    save,
                    notify,
                    watchlists: workspace.watchlists,
                  },
                }}
                books={workspace.books}
                trades={workspace.trades}
                watchlists={workspace.watchlists}
                openFunction={(symbol, fn) =>
                  link({ view: "security", ticker: symbol, fn })
                }
                saveScreens={(screens) =>
                  save((current) => ({ ...current, screens })).catch(
                    (error: Error) => {
                      notify(error.message, true);
                      throw error;
                    },
                  )
                }
              />
            ) : null}
            {view === "overlay" ? (
              <OverlayView
                spec={viewState?.spec}
                period={viewState?.period}
                onChange={(spec, period) =>
                  link({ view: "overlay", spec, period })
                }
                workspace={workspace}
                save={save}
                notify={notify}
              />
            ) : null}
            {view === "commodities" ? (
              <CommoditiesView
                tab={viewState?.fn}
                setTab={(fn) => link({ view: "commodities", fn })}
                refresh={refresh}
                select={(symbol) =>
                  link({ view: "security", ticker: symbol, fn: "GP" })
                }
              />
            ) : null}
            {view === "bonds" ? (
              <BondsView
                tab={viewState?.fn}
                setTab={(fn) => link({ view: "bonds", fn })}
                refresh={refresh}
                select={(symbol) =>
                  link({ view: "security", ticker: symbol, fn: "GP" })
                }
              />
            ) : null}
            {view === "watchlists" ? (
              <Watchlists
                lists={workspace.watchlists}
                listId={watchlist}
                setList={setWatchlist}
                add={() =>
                  setModal(workspace.watchlists.length ? "symbol" : "list")
                }
                save={save}
                select={choose}
                refresh={refresh}
              />
            ) : null}
            {view === "portfolio" ? (
              <Portfolio
                ticket={ticket}
                clearTicket={() => setTicket(null)}
                tab={viewState?.portfolioTab}
                setTab={(portfolioTab) =>
                  link({ view: "portfolio", portfolioTab })
                }
                workspace={workspace}
                save={save}
                select={choose}
                refresh={refresh}
                reload={mutate}
              />
            ) : null}
            {view === "research" ? (
              <Research
                onSearch={() => setSearch("")}
                tab={tab}
                setTab={(researchTab: ResearchTab) =>
                  link({
                    ...viewState,
                    view: "research",
                    ticker,
                    researchTab,
                    cik,
                  })
                }
                ticker={ticker}
                refresh={refresh}
                notes={workspace.notes}
                save={save}
                cik={cik}
                setCik={(next) =>
                  link({
                    ...viewState,
                    view: "research",
                    ticker,
                    researchTab: tab,
                    cik: next || undefined,
                  })
                }
                select={choose}
                onChart={() =>
                  link({ view: "markets", ticker, symbols: [ticker] })
                }
              />
            ) : null}
            {view === "alerts" ? (
              <Alerts
                alerts={workspace.alerts}
                signals={workspace.signals}
                routines={workspace.routines}
                openThread={useAI ? openThread : undefined}
                log={workspace.alertLog}
                ticker={ticker}
                save={save}
                reload={() => void mutate()}
                refresh={refresh}
                demo={account.demo}
                monitoring={monitoring}
                select={choose}
                proposed={proposed}
                clearProposed={() => setProposed(null)}
                notify={notify}
              />
            ) : null}
            {view === "reports" ? (
              <ReportsLibrary onAsk={useAI ? ask : undefined} />
            ) : null}
            {view === "memory" ? (
              <>
                <MemoryPanel />
                <DocumentsPanel />
              </>
            ) : null}
            {view === "settings" ? (
              <Settings
                workspace={workspace}
                account={account}
                save={save}
                onEditTicker={() => setTickerEditing(true)}
                onChangelog={openChangelog}
              />
            ) : null}
            <footer className="workspace-footer">
              <span>
                {liveStatus === "live"
                  ? "Live quotes streaming; history and fundamentals from Yahoo Finance"
                  : "Quotes are exchange-delayed when the live feed is off"}
              </span>
              <span>Times shown in your device’s time zone</span>
            </footer>
          </div>
        </main>
        <aside
          className="dock"
          id="assistant-dock"
          aria-label="Assistant"
          data-open={assistantOpen || undefined}
        >
          {mobile || fullScreen ? null : (
            <DockResizer
              width={dock.width}
              min={dock.min}
              max={dock.max}
              onResize={dock.set}
              onReset={dock.reset}
            />
          )}
          {useAI ? (
            <AssistantPanel
              ref={assistant}
              mode={assistantMode}
              onModeChange={mobile ? undefined : changeMode}
              context={context}
              onOpenView={openView}
              onProposeAlert={proposeAlert}
              onWorkspaceChanged={deskChanged}
              onOpenSymbol={choose}
              onClose={closeAssistant}
              onUnavailable={unavailable}
              hasBook={
                workspace.trades.length > 0 ||
                workspace.books.some((book) => book.broker)
              }
            />
          ) : (
            <LegacyAssistant
              ref={assistant}
              close={closeAssistant}
              ticker={ticker}
              currentDashboard={currentDashboard}
              navigate={openRequest}
              saved={workspace.requests}
              save={save}
            />
          )}
        </aside>
        {tickerEditing ? (
          <TickerEditor
            symbols={workspace.settings.ticker}
            save={save}
            close={() => setTickerEditing(false)}
          />
        ) : null}
        {search !== null ? (
          <SearchDialog
            initial={search}
            close={() => setSearch(null)}
            choose={(symbol) => {
              setSearch(null);
              if (view === "research")
                link({
                  view: "research",
                  ticker: symbol,
                  researchTab: "company",
                });
              else choose(symbol);
            }}
          />
        ) : null}
        {help ? (
          <CommandHelp
            close={() => setHelp(false)}
            onTour={beginTour}
            onChangelog={openChangelog}
          />
        ) : null}
        {changelog ? <ChangelogDialog close={closeChangelog} /> : null}
        {modal === "symbol" ? (
          <AddSymbolDialog
            lists={workspace.watchlists}
            listId={watchlist}
            close={() => setModal(null)}
            save={save}
          />
        ) : null}
        {modal === "list" ? (
          <ListEditor
            close={() => setModal(null)}
            save={save}
            created={setWatchlist}
          />
        ) : null}
        {alertDraft ? (
          <AlertEditor
            draft={alertDraft}
            channels={alertChannels.channels}
            save={save}
            close={() => setAlertDraft(null)}
            saved={(rule) =>
              notify(
                `Alert set: ${rule.symbol} ${describeRule(rule).toLowerCase()}.`,
              )
            }
            setupChannel={
              account.demo
                ? undefined
                : () => {
                    setAlertDraft(null);
                    go("alerts");
                  }
            }
          />
        ) : null}
        {notice ? (
          <div
            className={`toast ${notice.error ? "toast-error" : ""}`}
            role={notice.error ? "alert" : "status"}
          >
            {notice.text}
            <button
              type="button"
              onClick={() => setNotice(undefined)}
              aria-label="Dismiss message"
            >
              <X size={15} />
            </button>
          </div>
        ) : null}
      </div>
    </UniverseProvider>
  );
}
