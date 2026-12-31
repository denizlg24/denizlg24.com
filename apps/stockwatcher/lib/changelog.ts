/**
 * What the What's new window shows, newest first. Add a release at the top
 * when something people would notice ships; its id is what a workspace
 * remembers as seen, so a new id opens the window once for everybody.
 */
export type ChangelogMedia = {
  /** Under `public/changelog`, without extension: `.jpg`, and `.mp4` for a clip. */
  file: string;
  kind: "clip" | "image";
  alt: string;
};
export type ChangelogFeature = {
  id: string;
  title: string;
  body: string;
  /** Where it lives, as the dashboard's hash. */
  open?: string;
  media?: ChangelogMedia;
};
export type Release = {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  features: ChangelogFeature[];
  /** Smaller changes, one line each. */
  also: string[];
  /** Shown while the live IBKR feeds are on. Never give these media: `public` and the repository are open to anyone. */
  ibkr?: string[];
};

export const releases: Release[] = [
  {
    id: "2026-12-desk",
    date: "2026-12-31",
    title: "The economy, the Fed and AI, on your desk",
    features: [
      {
        id: "economics",
        title: "The US economy on one board",
        body: "Thirty indicators, from ISM surveys and inflation to jobs, housing and loans, each with the change, the miss against forecasts and where it sits in its five-year range. Compare any two, or one with the S&P 500, and see which tends to move first. Surprises adds up whether data beat expectations.",
        open: "monitor?fn=ECO",
        media: {
          file: "2026-12/economics",
          kind: "clip",
          alt: "Picking indicators on the Economics board and comparing one with the S&P 500",
        },
      },
      {
        id: "fed",
        title: "What the market expects from the Fed",
        body: "FED shows the odds of every target range after each meeting, how they moved over a week or months, and what the Kalshi betting market says. GDP follows the Atlanta Fed’s growth forecast through the quarter, with the releases that moved it.",
        open: "monitor?fn=FED",
        media: {
          file: "2026-12/fed",
          kind: "image",
          alt: "A table of the chance of each Fed target range after every meeting",
        },
      },
      {
        id: "compute",
        title: "AI compute",
        body: "GPU rents by model, tokens used by lab, capital spending by the largest AI builders, data centre construction and TSMC’s sales, all in AIX. Follow rents and tokens on your desk.",
        open: "monitor?fn=AIX",
        media: {
          file: "2026-12/compute",
          kind: "image",
          alt: "GPU rental prices and weekly token use by lab",
        },
      },
      {
        id: "groups",
        title: "Compare whole markets",
        body: "In Sectors, choose Whole market to rank every sector, industry, country or company size by returns, valuation or profitability, and to plot any two figures against each other.",
        open: "markets?fn=SECT",
        media: {
          file: "2026-12/groups",
          kind: "clip",
          alt: "Ranking industries by valuation and plotting price against growth",
        },
      },
      {
        id: "setup",
        title: "Start with a prompt",
        body: "Describe what you watch, then move, resize or add widgets in a preview. Setup uses no credits, and you can keep your current layout.",
        open: "desk",
        media: {
          file: "2026-12/setup",
          kind: "clip",
          alt: "Choosing a starter layout and rearranging widgets before saving",
        },
      },
    ],
    also: [
      "Options flow opens with dealer gamma by strike for SPY, QQQ, IWM or DIA.",
      "MKTC charts margin debt against the S&P 500, overdue loans, and which earnings estimates analysts are raising or cutting.",
    ],
  },
  {
    id: "2026-12-talk",
    date: "2026-12-29",
    title: "What people are saying, and one universe everywhere",
    features: [
      {
        id: "stocktwits",
        title: "StockTwits sentiment",
        body: "See how bullish StockTwits is on the market and on any US ticker, day by day, with the reason each trending name is trending. Then read what its posts are about, from results to short squeezes, and which way each topic leans.",
        open: "monitor?fn=STWT",
        media: {
          file: "2026-12/stocktwits",
          kind: "clip",
          alt: "Sorting the StockTwits board of trending tickers by watchers and by how bullish people are",
        },
      },
      {
        id: "calendar",
        title: "A calendar worth opening",
        body: "Earnings now show the result, the surprise and how the stock moved afterwards. New tabs preview the coming earnings season, list the week's economic releases with forecasts, and show who goes ex-dividend.",
        open: "monitor?fn=EVTS",
        media: {
          file: "2026-12/calendar",
          kind: "clip",
          alt: "Moving between earnings, the season preview, economic releases and dividends",
        },
      },
      {
        id: "universe",
        title: "Your universe, everywhere",
        body: "The universe and filters you choose now apply across the app. The monitors, the market map and the desk show only your names, and each board says how many it left out, with one click to see them all.",
        open: "monitor?fn=MOST",
        media: {
          file: "2026-12/universe",
          kind: "clip",
          alt: "Switching the universe on the top movers monitor",
        },
      },
      {
        id: "us-etfs",
        title: "US ETFs and an ETF screener",
        body: "Nearly 5,000 US funds join the European ones. Narrow them by category, issuer, fee, size, yield, dividend growth, options, money flowing in or out, and returns up to five years. The filters belong to your universe, so every monitor follows them.",
        open: "monitor?fn=ETFS",
        media: {
          file: "2026-12/us-etfs",
          kind: "clip",
          alt: "Filtering US ETFs by category, yield and fee",
        },
      },
    ],
    also: [
      "The news wire can sort by importance and filter by topic, and marks news that reads as good or bad for the stock.",
      "Most liked posts of the day sit beside the news wire.",
      "The WallStreetBets board shows the mood, the topic and the words used around each ticker.",
      "Top movers come from your universe and add most traded and unusual volume.",
      "The assistant can screen ETFs and read StockTwits, the week's economic releases and earnings results.",
      "The Stocktwits newsroom is a new source on the news wire.",
    ],
  },
  {
    id: "2026-12-assistant-tables",
    date: "2026-12-26",
    title: "Tables that keep every column",
    features: [
      {
        id: "tables",
        title: "Ask for a table, then keep adding to it",
        body: "The assistant now builds real tables. Ask for another column, company or sort order and the rest stays exactly as it was. Click a header to sort, open the table full screen, or save it as a CSV for Excel.",
        media: {
          file: "2026-12/tables",
          kind: "clip",
          alt: "Adding P/E and PEG columns to a table of companies in the assistant, then opening it full screen",
        },
      },
    ],
    also: [
      "Adding a column takes seconds and uses far fewer credits.",
      "Follow-up answers are shorter and no longer repeat earlier caveats.",
      "The assistant can screen the S&P 500 and other indices directly.",
      "A table from the conversation goes into a report whole, however many columns it has.",
      "Revenue and margins are right for banks and landlords such as M&T Bank, Huntington and Camden, which had counted only part of their revenue.",
      "Net income no longer picks up figures misstated in proxy filings, as had happened to Charles Schwab.",
    ],
  },
  {
    id: "2026-12-options-europe",
    date: "2026-12-26",
    title: "Options, Europe and faster answers",
    features: [
      {
        id: "contracts",
        title: "Open any option contract",
        body: "Click a price in the options chain to fill the window with that contract: its price, volume and implied volatility day by day. Hover to read any day, and step to the next strike without leaving.",
        open: "security?ticker=NVDA&fn=OMON",
        media: {
          file: "2026-12/contracts",
          kind: "clip",
          alt: "Opening an NVIDIA call from the options chain and reading its price and volume history",
        },
      },
      {
        id: "volatility",
        title: "Implied volatility over time",
        body: "See whether options are getting dearer or cheaper. IVOL follows it by horizon, next to how much the stock really moved, and for a single expiry over the past year.",
        open: "security?ticker=NVDA&fn=IVOL",
        media: {
          file: "2026-12/volatility",
          kind: "clip",
          alt: "NVIDIA's implied volatility charted over time",
        },
      },
      {
        id: "strategy",
        title: "Try a strategy before you trade it",
        body: "Pick a ready-made spread or build your own, leg by leg. You get the cost, the most it can make or lose, the breakeven and the chance of profit.",
        open: "security?ticker=NVDA&fn=OMON",
        media: {
          file: "2026-12/strategy",
          kind: "clip",
          alt: "Switching between option strategies and watching the payoff chart change",
        },
      },
      {
        id: "positioning",
        title: "Where the open contracts sit",
        body: "Open interest and estimated dealer gamma by strike, with the call wall, the put wall and max pain marked. Dealer figures are an estimate: nobody publishes who holds what.",
        open: "security?ticker=NVDA&fn=OMON",
        media: {
          file: "2026-12/positioning",
          kind: "image",
          alt: "NVIDIA's estimated dealer gamma by strike",
        },
      },
      {
        id: "europe",
        title: "European stocks",
        body: "Markets & sectors now covers more than 1,800 European companies on 15 exchanges. Switch between the US, Europe or both. The list, sectors, map and screener all follow.",
        open: "markets?fn=SECT",
        media: {
          file: "2026-12/europe",
          kind: "clip",
          alt: "Switching Markets and sectors from the US to Europe",
        },
      },
      {
        id: "etfs",
        title: "European ETFs",
        body: "Nearly 3,500 funds, each listed once with its other tickers underneath. Filter by what they hold, search by name, and sort by return, fee or how much they trade.",
        open: "markets?fn=ETFS",
        media: {
          file: "2026-12/etfs",
          kind: "clip",
          alt: "Searching and sorting the list of European ETFs",
        },
      },
      {
        id: "fundamentals",
        title: "Growth and quality columns",
        body: "Screen US companies on revenue growth, margins, return on capital and debt, worked out from their SEC filings.",
        open: "monitor?fn=EQS",
        media: {
          file: "2026-12/fundamentals",
          kind: "image",
          alt: "The stock table with revenue growth and margin columns",
        },
      },
    ],
    also: [
      "The assistant no longer times out on big questions, such as comparing the whole S&P 500.",
      "A stock's page shows the right functions straight away, instead of showing all of them and then hiding some.",
      "Expiries are grouped into weekly, monthly and long-dated.",
      "The assistant can work with options positioning, strategies and European stocks.",
    ],
    ibkr: [
      "Contract flow: click a strike, then Flow, to see trades split from the ask to the bid, with sweeps and spreads apart.",
      "Live bid, ask, sizes and greeks in the contract window while the market is open.",
      "BOOK on European, Korean and Abu Dhabi stocks: the best price across venues and the order book.",
      "BNDS on US stocks: the company's bonds against the Treasury curve.",
      "Markets, Live: index CFDs, currencies, metals and crypto.",
      "Bonds, Live curves: eight governments from 1 to 30 years.",
    ],
  },
];

export const latestRelease: string | null = releases[0]?.id ?? null;

/** Whether to open the window unasked: only for people who knew the app before this release. */
export const hasNews = (workspace: {
  tourSeen: boolean;
  changelogSeen: string | null;
}) =>
  workspace.tourSeen &&
  latestRelease !== null &&
  workspace.changelogSeen !== latestRelease;
