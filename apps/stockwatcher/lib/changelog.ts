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
  /** Shown only to the account the IBKR feeds belong to. Never give these media: the repository and `public` are open to anyone. */
  ownerOnly?: string[];
};

export const releases: Release[] = [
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
    ownerOnly: [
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
