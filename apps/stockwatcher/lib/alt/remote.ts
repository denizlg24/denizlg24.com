import "server-only";
import { type DatasetParams, relayDataset } from "../relay-datasets";
import type {
  FlightsRecent,
  FlightsTicker,
  PlayTicker,
  WsbFilter,
  WsbTicker,
  WsbTop,
} from "./archive/types";
import {
  type Releases,
  type Reports,
  releasesSchema,
  reportsSchema,
} from "./calendar/types";
import type {
  ContractsRecent,
  ContractsTicker,
  LobbyingFeed,
  LobbyingTicker,
  PacTicker,
  PacTop,
  RevolvingLobbyist,
} from "./gov/types";
import type { FailsTop, ShortTicker, ShortTop } from "./market/short-types";
import type {
  AppsTicker,
  AttentionTicker,
  OffExchangeSeries,
  OffExchangeTop,
  PatentsTicker,
  PolymarketMarkets,
  PolymarketTrades,
  WarnFeed,
  WarnTicker,
} from "./market/types";
import type {
  AuctionBoard,
  CotBoard,
  CotGroup,
  CotHistory,
} from "./rates/types";
import type {
  EtfHoldings,
  ExecComp,
  InstitutionalHolders,
  ManagerChanges,
  ManagerHit,
  ManagerHoldings,
} from "./sec/types";

import { socialBoardSchema, socialTickerSchema } from "./social/types";

/** Relay-backed reads with the signatures the assistant tools use. */
const get = <T>(dataset: string, params: DatasetParams = {}) =>
  relayDataset<T>(dataset, params);

export const wsbTop = (filter: WsbFilter, limit: number) =>
  get<WsbTop>("wsb.top", { filter, limit });
export const stocktwitsBoard = () =>
  relayDataset("stocktwits.board", {}, socialBoardSchema);
export const stocktwitsTicker = (symbol: string) =>
  relayDataset("stocktwits.ticker", { symbol }, socialTickerSchema);
export const economicWeek = (date: string) =>
  relayDataset<Releases>("calendar.economic", { date }, releasesSchema);
export const seasonPreview = () =>
  relayDataset<Reports>("calendar.season", {}, reportsSchema);
export const wsbTicker = (symbol: string, days: number) =>
  get<WsbTicker>("wsb.ticker", { symbol, days });
export const playTicker = (symbol: string, days: number) =>
  get<PlayTicker>("play.ticker", { symbol, days });
export const flightsTicker = (symbol: string, days: number) =>
  get<FlightsTicker>("flights.ticker", { symbol, days });
export const flightsRecent = (days: number, limit: number) =>
  get<FlightsRecent>("flights.recent", { days, limit });

export const contractsForTicker = (symbol: string, years: number) =>
  get<ContractsTicker>("contracts.ticker", { symbol, years });
export const recentContracts = (days: number, minAmount: number) =>
  get<ContractsRecent>("contracts.recent", { days, minAmount });
export const lobbyingForTicker = (symbol: string) =>
  get<LobbyingTicker>("lobbying.ticker", { symbol });
export const lobbyingFeed = (limit: number) =>
  get<LobbyingFeed>("lobbying.recent", { limit });
export const lobbyingRevolving = () =>
  get<{ revolving: RevolvingLobbyist[] }>("lobbying.revolving");
export const pacForTicker = (symbol: string, cycle?: number) =>
  get<PacTicker>("pac.ticker", { symbol, cycle });
export const topPacs = (cycle?: number) => get<PacTop>("pac.top", { cycle });

export const offExchangeTicker = (symbol: string, days: number) =>
  get<OffExchangeSeries>("offexchange.ticker", { symbol, days });
export const offExchangeTop = (
  sort: string,
  limit: number,
  minVolume: number,
) => get<OffExchangeTop>("offexchange.top", { sort, limit, minVolume });
export const polymarketTrades = (
  limit: number,
  minNotional: number,
  scope: "all" | "finance",
) => get<PolymarketTrades>("polymarket.trades", { limit, minNotional, scope });
export const polymarketMarkets = (tag: string) =>
  get<PolymarketMarkets>("polymarket.markets", { tag });
export const patentsTicker = (symbol: string) =>
  get<PatentsTicker>("patents.ticker", { symbol });
export const warnTicker = (symbol: string) =>
  get<WarnTicker>("warn.ticker", { symbol });
export async function warnRecent(
  state: string | null,
  days: number,
  limit: number,
) {
  const result = await get<WarnFeed>("warn.recent", {
    state: state ?? undefined,
    days,
  });
  return {
    ...result,
    data: { ...result.data, notices: result.data.notices.slice(0, limit) },
  };
}
export const appsTicker = (symbol: string) =>
  get<AppsTicker>("apps.ticker", { symbol });
export const wikiTicker = (symbol: string, days: number) =>
  get<AttentionTicker>("wiki.ticker", { symbol, days });

export const shortTicker = (symbol: string) =>
  get<ShortTicker>("shorts.ticker", { symbol });
export const shortTop = (sort: string, limit: number, minVolume: number) =>
  get<ShortTop>("shorts.top", { sort, limit, minVolume });
export const failsTop = (limit: number) =>
  get<FailsTop>("shorts.fails", { limit });
export const cotBoard = (group: CotGroup) =>
  get<CotBoard>("cot.board", { group });
export const cotHistory = (group: CotGroup, code: string) =>
  get<CotHistory>("cot.history", { group, code });
export const treasuryAuctions = () => get<AuctionBoard>("treasury.auctions");

export const managerHoldings = (params: DatasetParams) =>
  get<ManagerHoldings>("13f.manager", params);
export const managerChanges = (params: DatasetParams) =>
  get<ManagerChanges>("13f.changes", params);
export const searchManagers = (q: string) =>
  get<{ managers: ManagerHit[] }>("13f.search", { q });
export const institutionalHolders = (symbol: string, limit: number) =>
  get<InstitutionalHolders>("13f.holders", { symbol, limit });
export const execComp = (symbol: string) =>
  get<ExecComp>("comp.exec", { symbol });
export const etfHoldings = (symbol: string) =>
  get<EtfHoldings>("etf.holdings", { symbol });

export const dataset = get;
