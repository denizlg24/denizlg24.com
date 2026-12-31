import type { TradeSide } from "./models";
import { symbolPattern } from "./universes";

export const securityFunctions = [
  { code: "GP", label: "Price graph", detail: "Chart with studies" },
  { code: "DES", label: "Description", detail: "Profile and key statistics" },
  {
    code: "FA",
    label: "Financials",
    detail: "Income, balance sheet, cash flow",
  },
  { code: "ANR", label: "Analysts", detail: "Ratings, targets and changes" },
  { code: "ERN", label: "Earnings", detail: "Next report and EPS surprises" },
  { code: "HDS", label: "Holders", detail: "Institutions, funds and insiders" },
  { code: "MGMT", label: "Management", detail: "Officers, pay and governance" },
  { code: "DVD", label: "Dividends", detail: "Dividend and split history" },
  {
    code: "RELS",
    label: "Relationships",
    detail: "Peers, holders, indices, board",
  },
  {
    code: "SPLC",
    label: "Supply chain",
    detail: "Customers and suppliers from SEC filings",
  },
  { code: "CN", label: "Company news", detail: "Latest headlines" },
  {
    code: "HVT",
    label: "Volatility",
    detail: "Realised volatility, 10–90 day, with percentile",
  },
  {
    code: "BETA",
    label: "Beta",
    detail: "Regression vs any benchmark, rolling beta",
  },
  {
    code: "SEAS",
    label: "Seasonality",
    detail: "Monthly returns by year, averages and hit rate",
  },
  {
    code: "BTST",
    label: "Backtest",
    detail: "Test crossover, RSI, breakout and momentum rules",
  },
  {
    code: "CONG",
    label: "Congress",
    detail: "Trades and holdings disclosed by members of Congress",
  },
  {
    code: "INST",
    label: "13F holders",
    detail: "Institutional holders and quarterly changes from 13F filings",
  },
  {
    code: "EXEC",
    label: "Executive pay",
    detail: "Summary compensation table and pay versus performance",
  },
  {
    code: "ETF",
    label: "ETF holdings",
    detail: "Fund holdings from SEC N-PORT filings",
  },
  {
    code: "CONT",
    label: "Contracts",
    detail: "Federal contract awards from USAspending",
  },
  {
    code: "PACS",
    label: "PAC giving",
    detail: "Corporate PAC money and recipients from the FEC",
  },
  {
    code: "DARK",
    label: "Off-exchange",
    detail: "FINRA off-exchange and short volume (DPI)",
  },
  {
    code: "APPR",
    label: "App ratings",
    detail: "App Store ratings and their history",
  },
  {
    code: "WIKI",
    label: "Attention",
    detail: "Wikipedia page views and spikes",
  },
  {
    code: "WARN",
    label: "Layoffs",
    detail: "WARN layoff notices filed with states",
  },
  {
    code: "STWT",
    label: "StockTwits sentiment",
    detail: "Bullish share, message volume and what the posts are about",
  },
  {
    code: "WSB",
    label: "Reddit mentions",
    detail: "WallStreetBets mentions, mood, words and rank history",
  },
  {
    code: "ACFT",
    label: "Corporate jets",
    detail: "Registered aircraft and their flights",
  },
  {
    code: "SI",
    label: "Short interest",
    detail: "Shares short, days to cover, borrow fee, fails to deliver",
  },
  {
    code: "OMON",
    label: "Options",
    detail: "Chain, greeks, large flows, open interest and max pain",
  },
  {
    code: "IVOL",
    label: "Implied volatility",
    detail: "IV history, skew and term structure against realised",
  },
  {
    code: "CRPR",
    label: "Debt rating",
    detail: "Agency ratings, estimated rating and leverage",
  },
  {
    code: "FLOW",
    label: "Fund flows",
    detail: "ETF inflows, outflows and net creations",
  },
  {
    code: "VOLU",
    label: "Volume",
    detail: "Volume by day, week, month, quarter and year, and its change",
  },
] as const;

/**
 * Functions on the owner's IBKR feeds. Kept apart so that nothing lists them
 * unless it has asked for access (`useIbkr`).
 */
export const ibkrFunctions = [
  {
    code: "BOOK",
    label: "Live book",
    detail: "Live quotes and order books on alternative venues",
  },
  {
    code: "BNDS",
    label: "Bonds",
    detail: "The company's bonds, their yields and spreads to Treasuries",
  },
] as const;
export type IbkrFunction = (typeof ibkrFunctions)[number]["code"];
export type SecurityFunction =
  | (typeof securityFunctions)[number]["code"]
  | IbkrFunction;
export const isIbkrFunction = (fn: SecurityFunction): fn is IbkrFunction =>
  ibkrFunctions.some((item) => item.code === fn);

export const altSecurityFunctions = [
  "CONG",
  "INST",
  "EXEC",
  "ETF",
  "CONT",
  "PACS",
  "SI",
  "DARK",
  "APPR",
  "WIKI",
  "WARN",
  "STWT",
  "WSB",
  "ACFT",
] as const satisfies readonly SecurityFunction[];
export type AltSecurityFunction = (typeof altSecurityFunctions)[number];
export const isAltSecurityFunction = (
  fn: SecurityFunction,
): fn is AltSecurityFunction =>
  (altSecurityFunctions as readonly string[]).includes(fn);

export const monitorFunctions = [
  {
    code: "MOST",
    label: "Most active",
    detail: "Top gainers, losers and volume",
  },
  { code: "WEI", label: "World indices", detail: "Global equity benchmarks" },
  {
    code: "AIX",
    label: "AI compute",
    detail: "GPU rents, token use, capital spending and chip sales",
  },
  {
    code: "ECO",
    label: "Economics",
    detail: "Surveys, inflation, jobs, housing and surprises",
  },
  {
    code: "FED",
    label: "Fed watch",
    detail: "Odds of each rate decision, priced by futures",
  },
  {
    code: "GDP",
    label: "GDPNow",
    detail: "The Atlanta Fed's running forecast of growth",
  },
  {
    code: "MKTC",
    label: "Market charts",
    detail: "Margin debt, overdue loans, surprises, estimate revisions",
  },
  {
    code: "GC",
    label: "Yield curve",
    detail: "US Treasury curve, 2s10s and 3m10y",
  },
  { code: "FXC", label: "FX crosses", detail: "Currency cross-rate matrix" },
  {
    code: "CMDTY",
    label: "Commodities",
    detail: "Energy, metals and agriculture futures",
  },
  {
    code: "CRYP",
    label: "Crypto",
    detail: "Digital assets and listed proxies",
  },
  {
    code: "CORR",
    label: "Correlation",
    detail: "Correlation matrix, e.g. CORR AAPL MSFT NVDA",
  },
  {
    code: "EQS",
    label: "Screener",
    detail: "Screen your universe by size, valuation, moves and range",
  },
  {
    code: "ETFS",
    label: "ETF screener",
    detail:
      "Screen US and European ETFs by category, issuer, fee, size and more",
  },
  {
    code: "RRG",
    label: "Rotation",
    detail: "Relative rotation of sectors, regions and factors",
  },
  {
    code: "GRID",
    label: "Chart grid",
    detail: "Up to nine linked charts, e.g. GRID AAPL MSFT NVDA SPY",
  },
  {
    code: "PRSK",
    label: "Portfolio risk",
    detail: "VaR, beta, risk contribution and stress of your book",
  },
  {
    code: "TOP",
    label: "News wire",
    detail: "Headlines by importance and topic, and the most-liked posts",
  },
  {
    code: "EVTS",
    label: "Calendar",
    detail: "Earnings, economic releases, dividends and the season ahead",
  },
  {
    code: "FEAR",
    label: "Fear & Greed",
    detail: "CNN sentiment index, history, drivers and alerts",
  },
  {
    code: "CONG",
    label: "Congress trades",
    detail: "Latest House and Senate stock trade disclosures",
  },
  {
    code: "TRMP",
    label: "Presidential trades",
    detail: "Transactions in the President's OGE 278-T reports",
  },
  {
    code: "FUND",
    label: "13F managers",
    detail: "Any fund manager's holdings and quarterly changes",
  },
  {
    code: "CONT",
    label: "Contracts",
    detail: "Largest recent federal contract awards",
  },
  {
    code: "PACS",
    label: "Corporate PACs",
    detail: "Top corporate PACs by giving this cycle",
  },
  {
    code: "SI",
    label: "Most shorted",
    detail: "Short interest, days to cover, borrow fees and fails",
  },
  {
    code: "DARK",
    label: "Off-exchange",
    detail: "Highest off-exchange and short volume today",
  },
  {
    code: "PMKT",
    label: "Polymarket",
    detail: "Prediction-market odds and the largest trades",
  },
  {
    code: "WARN",
    label: "Layoffs",
    detail: "Latest WARN layoff notices by state",
  },
  {
    code: "STWT",
    label: "StockTwits",
    detail: "Trending tickers, their sentiment and what people talk about",
  },
  {
    code: "WSB",
    label: "Retail attention",
    detail: "Most-mentioned tickers on WallStreetBets, with mood and topics",
  },
  {
    code: "ACFT",
    label: "Corporate jets",
    detail: "Latest corporate jet flights across companies",
  },
  {
    code: "OFLO",
    label: "Options flow",
    detail: "Largest option volume and premium across the market",
  },
] as const;
export type MonitorFunction = (typeof monitorFunctions)[number]["code"];

export const altMonitorFunctions = [
  "CONG",
  "TRMP",
  "FUND",
  "CONT",
  "PACS",
  "SI",
  "DARK",
  "PMKT",
  "WARN",
  "STWT",
  "WSB",
  "ACFT",
] as const satisfies readonly MonitorFunction[];
export type AltMonitorFunction = (typeof altMonitorFunctions)[number];
export const isAltMonitorFunction = (
  fn: MonitorFunction,
): fn is AltMonitorFunction =>
  (altMonitorFunctions as readonly string[]).includes(fn);

/** Monitors that list stocks, so they show the universe and its control. */
export const universeMonitors: readonly MonitorFunction[] = [
  "MOST",
  "EQS",
  "ETFS",
  "TOP",
  "EVTS",
  "CONG",
  "TRMP",
  "CONT",
  "PACS",
  "SI",
  "DARK",
  "WARN",
  "STWT",
  "WSB",
  "ACFT",
  "OFLO",
];

export const overlayFunction = {
  code: "G",
  label: "Overlay chart",
  detail: "Overlay any tickers, FRED series and ratios, e.g. G ^GSPC ^VIX",
} as const;

export const workspaceFunctions = [
  { code: "DESK", label: "Desk", detail: "Your launchpad", view: "desk" },
  {
    code: "MKT",
    label: "Markets & sectors",
    detail: "Your universe, sectors, heat map and compare",
    view: "markets",
  },
  {
    code: "SECT",
    label: "Sectors",
    detail: "Sector and industry returns, breadth and constituents",
    view: "markets",
  },
  {
    code: "COMM",
    label: "Commodities",
    detail: "Futures board, curves, CFTC positioning and ratios",
    view: "commodities",
  },
  {
    code: "BOND",
    label: "Bonds",
    detail: "Treasury curve, spreads, credit, real yields and auctions",
    view: "bonds",
  },
  {
    code: "PORT",
    label: "Portfolio",
    detail: "Positions and P&L",
    view: "portfolio",
  },
  {
    code: "PA",
    label: "Portfolio analytics",
    detail: "Exposure, attribution, catalysts and posture",
    view: "portfolio",
  },
  {
    code: "REBAL",
    label: "Rebalance",
    detail: "Target weights, drift and an order list",
    view: "portfolio",
  },
  {
    code: "W",
    label: "Watchlists",
    detail: "Quote monitors",
    view: "watchlists",
  },
  { code: "ALRT", label: "Alerts", detail: "Price alerts", view: "alerts" },
  {
    code: "RES",
    label: "Research",
    detail: "Filings and journal",
    view: "research",
  },
  {
    code: "RPT",
    label: "Reports",
    detail: "Saved reports and decks",
    view: "reports",
  },
  { code: "PREF", label: "Settings", detail: "Preferences", view: "settings" },
] as const;
type WorkspaceCode = (typeof workspaceFunctions)[number]["code"];
export type WorkspaceView = (typeof workspaceFunctions)[number]["view"];

export type PortfolioTab = "overview" | "positions" | "rebalance" | "ledger";
const portfolioTabs = new Map<string, PortfolioTab>([
  ["PA", "overview"],
  ["EXPO", "overview"],
  ["EXPOSURE", "overview"],
  ["ATTR", "overview"],
  ["CATS", "overview"],
  ["REBAL", "rebalance"],
  ["REB", "rebalance"],
  ["PREB", "rebalance"],
  ["TARGETS", "rebalance"],
  ["ORDERS", "rebalance"],
  ["POS", "positions"],
  ["TRAN", "ledger"],
  ["TRADES", "ledger"],
]);

/** Sections of the Markets view, kept in the dashboard state's `fn`. */
export const marketTabs = [
  { code: "LIST", label: "Universe" },
  { code: "SECT", label: "Sectors" },
  { code: "ETFS", label: "ETFs" },
  { code: "MAP", label: "Map & compare" },
  { code: "OFLO", label: "Options flow" },
] as const;
/** On the owner's IBKR feeds, like `ibkrFunctions`. */
export const ibkrMarketTab = { code: "LIVE", label: "Live" } as const;
export type MarketTab =
  | (typeof marketTabs)[number]["code"]
  | typeof ibkrMarketTab.code;
const marketCodes = new Map<string, MarketTab>([
  ["SECT", "SECT"],
  ["SECTORS", "SECT"],
  ["UNIV", "LIST"],
  ["UNIVERSE", "LIST"],
  ["IMAP", "MAP"],
]);

export type TradeTicket = {
  side: TradeSide;
  quantity: number | null;
  symbol: string | null;
  price: number | null;
};

export const tradeFunctions = [
  {
    code: "BUY",
    label: "Record a buy",
    detail: "BUY 100 AAPL @ 180, or without a price for the last trade",
  },
  {
    code: "SELL",
    label: "Record a sale",
    detail: "SELL 50 NVDA @ 150, or without a price for the last trade",
  },
  {
    code: "SHORT",
    label: "Record a short sale",
    detail: "SHORT 50 TSLA @ 400; a bare SHORT opens short interest",
  },
  {
    code: "COVER",
    label: "Record a cover",
    detail: "COVER 50 TSLA @ 380 buys back a short",
  },
] as const;

const tradePattern =
  /^(BUY|SELL|SHORT|COVER|B|S)(?: ([\d,]*\.?\d+))?(?: ([A-Z0-9.^=-]{1,24}))?(?: ?@ ?([\d,]*\.?\d+))?$/;

/** `BUY 100 AAPL @ 180`, `SELL 50 NVDA`, or a bare `BUY` for an empty ticket. */
export function parseTrade(input: string): TradeTicket | null {
  const match = tradePattern.exec(
    input.trim().toUpperCase().replace(/\s+/g, " "),
  );
  if (!match) return null;
  const [, verb, quantity, symbol, price] = match;
  if ((verb === "B" || verb === "S") && !quantity) return null;
  if (symbol && !symbolPattern.test(symbol)) return null;
  if (verb === "SHORT" && !quantity) return null;
  const number = (text: string | undefined) => {
    if (!text) return null;
    const value = Number(text.replace(/,/g, ""));
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  return {
    side:
      verb === "SHORT"
        ? "short"
        : verb === "COVER"
          ? "cover"
          : verb.startsWith("B")
            ? "buy"
            : "sell",
    quantity: number(quantity),
    symbol: symbol ?? null,
    price: number(price),
  };
}

export type Command =
  | { kind: "trade"; ticket: TradeTicket }
  | { kind: "portfolio"; tab: PortfolioTab }
  | { kind: "market"; tab: MarketTab }
  | { kind: "security"; ticker: string; fn: SecurityFunction }
  | { kind: "monitor"; fn: MonitorFunction; symbols?: string[] }
  | { kind: "overlay"; series: string[] }
  | { kind: "view"; view: WorkspaceView }
  | { kind: "help" }
  | { kind: "tour" }
  | { kind: "changelog" }
  | { kind: "search"; query: string };

const securityCodes = new Map<string, SecurityFunction>(
  securityFunctions.map((item) => [item.code, item.code]),
);
const aliases: Record<string, SecurityFunction> = {
  CHART: "GP",
  GIP: "GP",
  INFO: "DES",
  BIO: "DES",
  FIN: "FA",
  ANALYST: "ANR",
  EE: "ERN",
  EVTS: "ERN",
  OWN: "HDS",
  HOLD: "HDS",
  PEOPLE: "MGMT",
  BOARD: "MGMT",
  DVDS: "DVD",
  RV: "RELS",
  PEERS: "RELS",
  N: "CN",
  NEWS: "CN",
  HVG: "HVT",
  VOL: "HVT",
  HV: "HVT",
  REG: "BETA",
  SEASON: "SEAS",
  BT: "BTST",
  BACKTEST: "BTST",
  SPLY: "SPLC",
  SUPPLY: "SPLC",
  CONGRESS: "CONG",
  "13F": "INST",
  INSTITUTIONS: "INST",
  PAY: "EXEC",
  COMPENSATION: "EXEC",
  ETFH: "ETF",
  CONTRACTS: "CONT",
  PAC: "PACS",
  DPI: "DARK",
  OTC: "DARK",
  SHORT: "SI",
  SHORTS: "SI",
  CTB: "SI",
  BORROW: "SI",
  FTD: "SI",
  RATINGS: "APPR",
  PAGEVIEWS: "WIKI",
  LAYOFFS: "WARN",
  STOCKTWITS: "STWT",
  TWITS: "STWT",
  REDDIT: "WSB",
  WALLSTREETBETS: "WSB",
  FLIGHTS: "ACFT",
  JET: "ACFT",
  OPTIONS: "OMON",
  CHAIN: "OMON",
  GREEKS: "OMON",
  IV: "IVOL",
  SKEW: "IVOL",
  RATE: "CRPR",
  RATING: "CRPR",
  CREDIT: "CRPR",
  FLOWS: "FLOW",
  VOLUME: "VOLU",
};
const ibkrCodes = new Map<string, IbkrFunction>([
  ["BOOK", "BOOK"],
  ["DEPTH", "BOOK"],
  ["L2", "BOOK"],
  ["BNDS", "BNDS"],
  ["BONDS", "BNDS"],
]);
const monitorCodes = new Map<string, MonitorFunction>([
  ["MOST", "MOST"],
  ["TOP", "MOST"],
  ["MOV", "MOST"],
  ["WEI", "WEI"],
  ["WI", "WEI"],
  ["AIX", "AIX"],
  ["GPU", "AIX"],
  ["GDP", "GDP"],
  ["GDPNOW", "GDP"],
  ["FED", "FED"],
  ["FEDWATCH", "FED"],
  ["FEDFUNDS", "FED"],
  ["FOMC", "FED"],
  ["WIRP", "FED"],
  ["MKTC", "MKTC"],
  ["MARGIN", "MKTC"],
  ["ECO", "ECO"],
  ["ECST", "ECO"],
  ["MACRO", "ECO"],
  ["GC", "GC"],
  ["YC", "GC"],
  ["CURVE", "GC"],
  ["FXC", "FXC"],
  ["FX", "FXC"],
  ["WCR", "FXC"],
  ["CMDTY", "CMDTY"],
  ["GLCO", "CMDTY"],
  ["COMMODITIES", "CMDTY"],
  ["CRYP", "CRYP"],
  ["CRYPTO", "CRYP"],
  ["XBT", "CRYP"],
  ["CORR", "CORR"],
  ["CORRELATION", "CORR"],
  ["EQS", "EQS"],
  ["SCRN", "EQS"],
  ["SCREEN", "EQS"],
  ["ETFS", "ETFS"],
  ["RRG", "RRG"],
  ["ROT", "RRG"],
  ["ROTATION", "RRG"],
  ["GRID", "GRID"],
  ["MULTI", "GRID"],
  ["GRAPHS", "GRID"],
  ["PRSK", "PRSK"],
  ["RISK", "PRSK"],
  ["VAR", "PRSK"],
  ["MARS", "PRSK"],
  ["TOP", "TOP"],
  ["NI", "TOP"],
  ["WIRE", "TOP"],
  ["EVTS", "EVTS"],
  ["ACDR", "EVTS"],
  ["CAL", "EVTS"],
  ["CALENDAR", "EVTS"],
  ["FEAR", "FEAR"],
  ["SENT", "FEAR"],
  ["CONG", "CONG"],
  ["CONGRESS", "CONG"],
  ["TRMP", "TRMP"],
  ["POTUS", "TRMP"],
  ["FUND", "FUND"],
  ["13F", "FUND"],
  ["MANAGERS", "FUND"],
  ["CONT", "CONT"],
  ["CONTRACTS", "CONT"],
  ["PACS", "PACS"],
  ["DARK", "DARK"],
  ["DPI", "DARK"],
  ["SI", "SI"],
  ["SHORT", "SI"],
  ["SHORTS", "SI"],
  ["CTB", "SI"],
  ["BORROW", "SI"],
  ["FTD", "SI"],
  ["PMKT", "PMKT"],
  ["POLYMARKET", "PMKT"],
  ["WARN", "WARN"],
  ["LAYOFFS", "WARN"],
  ["STWT", "STWT"],
  ["STOCKTWITS", "STWT"],
  ["TWITS", "STWT"],
  ["WSB", "WSB"],
  ["REDDIT", "WSB"],
  ["ACFT", "ACFT"],
  ["FLIGHTS", "ACFT"],
  ["OFLO", "OFLO"],
  ["UNUSUAL", "OFLO"],
]);
const workspaceCodes = new Map<string, WorkspaceView>([
  ...workspaceFunctions.map((item): [WorkspaceCode, WorkspaceView] => [
    item.code,
    item.view,
  ]),
  ["LAUNCH", "desk"],
  ["BLP", "desk"],
  ["HOME", "desk"],
  ["PRTU", "portfolio"],
  ["PORTFOLIO", "portfolio"],
  ["WATCH", "watchlists"],
  ["COMMS", "commodities"],
  ["FUTURES", "commodities"],
  ["BONDS", "bonds"],
  ["FI", "bonds"],
  ["RATES", "bonds"],
  ["TSY", "bonds"],
  ["SETTINGS", "settings"],
]);
const yellowKeys = new Set([
  "EQUITY",
  "EQ",
  "INDEX",
  "CURNCY",
  "COMDTY",
  "CORP",
  "GOVT",
  "GO",
  "<GO>",
]);
const exchangeCodes = new Set(["US", "UN", "UQ", "UW", "LN", "GY", "FP", "NA"]);

const securityFunction = (word: string, ibkr: boolean) =>
  securityCodes.get(word) ??
  aliases[word] ??
  (ibkr ? ibkrCodes.get(word) : undefined);

/**
 * Parses terminal-style input: `AAPL DES`, `AAPL US Equity GP <GO>`, `MOST`,
 * or a bare function such as `ANR`, which applies to the current security.
 * `ibkr` also reads the codes only accounts with the IBKR feeds have.
 */
export function parseCommand(
  input: string,
  current?: string,
  ibkr = false,
): Command | null {
  const ticket = parseTrade(input);
  if (ticket) return { kind: "trade", ticket };
  const words = input
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter((word) => word && !yellowKeys.has(word));
  if (words.length === 0) return null;
  if (words[0] === "G" || words[0] === "OV") {
    const rest = input
      .trim()
      .toUpperCase()
      .replace(/^(G|OV)\b/, "")
      .trim();
    const parts = /[;,]/.test(rest)
      ? rest.split(/[;,]/)
      : /[+*/()]|\s-\s/.test(rest)
        ? [rest]
        : rest.split(/\s+/);
    const series = parts
      .map((part) => part.trim())
      .filter(Boolean)
      .slice(0, 8);
    return { kind: "overlay", series };
  }
  const leading = monitorCodes.get(words[0]);
  if (
    leading &&
    words.length > 1 &&
    words.slice(1).every((word) => symbolPattern.test(word))
  )
    return { kind: "monitor", fn: leading, symbols: words.slice(1, 31) };
  if (words.length === 1) {
    const [word] = words;
    if (word === "HELP" || word === "?" || word === "HL")
      return { kind: "help" };
    if (word === "TOUR" || word === "GUIDE") return { kind: "tour" };
    if (word === "WHATSNEW" || word === "CHANGELOG")
      return { kind: "changelog" };
    const numbered = /^\d{1,2}$/.test(word)
      ? [...securityFunctions, ...(ibkr ? ibkrFunctions : [])][Number(word) - 1]
          ?.code
      : undefined;
    if (numbered && current)
      return { kind: "security", ticker: current, fn: numbered };
    const monitor = monitorCodes.get(word);
    if (monitor) return { kind: "monitor", fn: monitor };
    const tab = portfolioTabs.get(word);
    if (tab) return { kind: "portfolio", tab };
    const section =
      ibkr && word === ibkrMarketTab.code
        ? ibkrMarketTab.code
        : marketCodes.get(word);
    if (section) return { kind: "market", tab: section };
    const view = workspaceCodes.get(word);
    if (view) return { kind: "view", view };
    const fn = securityFunction(word, ibkr);
    if (fn && current) return { kind: "security", ticker: current, fn };
    if (symbolPattern.test(word))
      return { kind: "security", ticker: word, fn: "GP" };
    return { kind: "search", query: input.trim() };
  }
  const last = words.at(-1) ?? "";
  const fn = securityFunction(last, ibkr);
  const tickerWords = (fn ? words.slice(0, -1) : words).filter(
    (word, i) => i === 0 || !exchangeCodes.has(word),
  );
  if (tickerWords.length === 1 && symbolPattern.test(tickerWords[0]))
    return { kind: "security", ticker: tickerWords[0], fn: fn ?? "GP" };
  return { kind: "search", query: input.trim() };
}

/** Bloomberg-style market keys: F-key → command. */
export const functionKeys: { key: string; command: string; label: string }[] = [
  { key: "F1", command: "HELP", label: "Help and function directory" },
  { key: "F2", command: "GC", label: "Govt · Treasury curve" },
  { key: "F3", command: "TOP", label: "News wire" },
  { key: "F4", command: "EVTS", label: "Earnings calendar" },
  { key: "F6", command: "MOST", label: "Most active" },
  { key: "F7", command: "PRSK", label: "Portfolio risk" },
  { key: "F8", command: "EQS", label: "Equity · screener" },
  { key: "F9", command: "GLCO", label: "Comdty · commodities" },
  { key: "F10", command: "WEI", label: "Index · world indices" },
  { key: "F11", command: "FXC", label: "Crncy · FX crosses" },
];

export const shortcuts: { keys: string; label: string }[] = [
  { keys: "Just type", label: "Any letter or digit opens the command line" },
  { keys: "/ or ⌘/Ctrl K", label: "Open the command line" },
  { keys: "↑ ↓ (empty command line)", label: "Recall earlier commands" },
  { keys: "Tab", label: "Complete the highlighted suggestion" },
  { keys: "12 <GO>", label: "Open the security function by number" },
  {
    keys: "BUY 100 AAPL @ 180",
    label: "Record a trade in the open portfolio; the price is optional",
  },
  { keys: "?", label: "Keyboard map and function directory" },
  { keys: "⌘/Ctrl J", label: "Toggle the assistant" },
  { keys: "Alt T / Alt W", label: "New panel tab / close tab" },
  { keys: "Alt ← → / Alt 1–9", label: "Switch panel tabs" },
  {
    keys: "⇧T ⇧R ⇧H ⇧V ⇧B ⇧F ⇧C ⇧N ⇧M ⇧A ⇧E",
    label:
      "Chart tools: trend, ray, level, vertical, box, Fibonacci, channel, note, measure, alert, erase",
  },
  { keys: "Esc", label: "Back to the chart cursor, leave full screen" },
  { keys: "Wheel / drag / double-click", label: "Zoom, pan and reset a chart" },
];

export type FunctionScope = "security" | "monitor" | "workspace";
export type FunctionEntry = {
  code: string;
  label: string;
  detail: string;
  scope: FunctionScope;
};

const aliasesFor = (code: string, scope: FunctionScope): string[] => {
  if (scope === "security")
    return Object.entries(aliases)
      .filter(([, target]) => target === code)
      .map(([alias]) => alias);
  if (scope === "monitor")
    return [...monitorCodes]
      .filter(([alias, target]) => target === code && alias !== code)
      .map(([alias]) => alias);
  const tab = portfolioTabs.get(code);
  if (tab)
    return [...portfolioTabs]
      .filter(([alias, target]) => target === tab && alias !== code)
      .map(([alias]) => alias);
  if (code === "SECT") return ["SECTORS"];
  if (code === "MKT") return ["UNIV", "UNIVERSE", "IMAP"];
  return [...workspaceCodes]
    .filter(
      ([alias, view]) =>
        alias !== code &&
        workspaceFunctions.some(
          (item) => item.code === code && item.view === view,
        ),
    )
    .map(([alias]) => alias);
};

const searchable = (
  entry: FunctionEntry,
  aliases: string[],
): FunctionEntry & { aliases: string[]; words: string[] } => ({
  ...entry,
  aliases,
  words: `${entry.label} ${entry.detail}`.toUpperCase().split(/[^A-Z0-9&]+/),
});

const directory = [
  ...securityFunctions.map((item) => ({ ...item, scope: "security" as const })),
  ...monitorFunctions.map((item) => ({ ...item, scope: "monitor" as const })),
  { ...overlayFunction, scope: "monitor" as const },
  ...workspaceFunctions.map((item) => ({
    code: item.code,
    label: item.label,
    detail: item.detail,
    scope: "workspace" as const,
  })),
  ...tradeFunctions.map((item) => ({ ...item, scope: "workspace" as const })),
].map((item) => searchable(item, aliasesFor(item.code, item.scope)));

/** The Live tab as the command line and the function directory name it. */
export const liveMarketsEntry: FunctionEntry = {
  code: ibkrMarketTab.code,
  label: "Live markets",
  detail: "Index CFDs, currencies, metals, crypto and funds, live",
  scope: "workspace",
};
const ibkrDirectory = [
  ...ibkrFunctions.map((item) =>
    searchable(
      { ...item, scope: "security" },
      [...ibkrCodes].flatMap(([alias, code]) =>
        code === item.code && alias !== code ? [alias] : [],
      ),
    ),
  ),
  searchable(liveMarketsEntry, []),
];

function score(entry: (typeof directory)[number], word: string): number {
  if (entry.code === word) return 100;
  if (entry.code.startsWith(word)) return 90 - entry.code.length;
  if (entry.aliases.includes(word)) return 75;
  if (entry.aliases.some((alias) => alias.startsWith(word))) return 60;
  if (word.length < 2) return 0;
  if (entry.label.toUpperCase().startsWith(word)) return 55;
  if (entry.words.some((part) => part.startsWith(word)))
    return entry.label.toUpperCase().includes(word) ? 45 : 30;
  return 0;
}

/**
 * Ranks every function against the last word typed: code, then alias, then
 * a word of its label or description, so `RISK`, `NEWS` or `YIELD` find
 * PRSK, CN and GC.
 */
export function suggestFunctions(
  input: string,
  limit = 6,
  ibkr = false,
): FunctionEntry[] {
  const word = input.trim().toUpperCase().split(/\s+/).at(-1) ?? "";
  if (!word) return [];
  const seen = new Set<string>();
  return (ibkr ? [...directory, ...ibkrDirectory] : directory)
    .map((entry) => ({ entry, score: score(entry, word) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ entry }) => ({
      code: entry.code,
      label: entry.label,
      detail: entry.detail,
      scope: entry.scope,
    }))
    .filter((item) => {
      const key = `${item.scope}:${item.code}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}
