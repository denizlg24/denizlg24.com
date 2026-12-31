<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Stockwatcher

Product truth is `PRODUCT.md`, the visual system `DESIGN.md`, operator detail (env,
OIDC client, IBKR, alert channels, Stripe setup) `README.md`.

| Area | File |
|---|---|
| Credits, Stripe, per-user gateway keys | `lib/billing/AGENTS.md` |
| Assistant: prompt cache, tables, MCP server | `lib/ai/AGENTS.md` |
| Worker, queue, schedules, routines | `lib/jobs/AGENTS.md` |
| Options, trades, the live IBKR feeds | `components/options/AGENTS.md` |

## Ground rules

- **Not single-user.** Anyone the tenant admits signs in, so the root "no explanatory
  copy" rule does not apply. Tenant tokens never carry `superuser`; `/admin` is gated
  by `STOCKWATCHER_ADMIN_SUBJECTS`.
- **No workspace dependencies, on purpose.** It uses plain OIDC (`openid-client`), not
  `@denizlg24/auth`, and the relay's public contract.
- **`next build` must run under node**, because `node:sqlite` backs preview
  workspaces. Do not move the build stage to an `oven/bun` image.
- Production state is Postgres, and the app creates its own prefixed tables on first
  connection. SQLite only serves previews (`DEMO_MODE`) and is lost with the container.
- `bun run test:e2e` (Playwright) is not part of `test`, so CI never runs it.
- Local sign-in needs `http://localhost:3013/auth/callback` on the tenant client;
  preview works without it.
- **A feature people would notice ships with a changelog entry and a clip, in the same
  PR**: `lib/changelog.ts` plus a scene in `scripts/changelog-media.ts`. A new release id
  opens the window once for everybody; small changes go in `also`. `public` and this
  repository are open to anyone, so IBKR's live screens may be described but never
  pictured.

## Market data

- **Every fetch goes through `apps/markets-relay`; this app calls no publisher.**
  Datasets are `GET /v1/data/<dataset>` there and `relayDataset` or `lib/alt/remote.ts`
  here; the browser goes through `/api/alt?dataset=`. The relay shares no code with this
  app, so a dataset's type is duplicated in `lib/alt`: change both. Source notes, keys
  and licences are in the relay's README.
- **Never fetch SEC companyfacts per symbol** (about 4 MB each). `loadFundamentals` asks
  for many companies per call and reports what is still pending as missing. A null
  ratio means the company does not report it usably: never show it as zero.
- `lib/revenue-parts.ts` mirrors the relay's `fundamentals/revenue.ts`: change both.
- Use the relay's `fred.series`, not `/v1/macro`, which only serves its own catalog.
- **Caches live in Redis** (`lib/redis.ts`) and fall back to process memory. The account
  may only touch `proj_stockwatcher:*`; ioredis prepends `REDIS_KEY_PREFIX`, so never put
  the prefix in a key.
- `lib/news` merges sources into one story per event. GlobeNewswire and Reddit refuse
  server requests, and GDELT allows one request per five seconds.
- **What posts and headlines say is read by Jev** (`lib/talk/judge.ts`), a cheap
  evaluation model that picks from fixed answers, so untrusted text can at worst earn a
  wrong label. Verdicts are cached by text and shared by every user, under a daily cap the
  app pays for: nothing user-specific may enter them. It fails open, to text without topics.
- No publisher gives readers' votes, so "most important" news is judged, never counted.
  Likes exist only on StockTwits posts. Reddit's text is out of reach, so WSB topics come
  from the words ApeWisdom lists.
- The Nasdaq earnings calendar often hangs, so Finviz is the main source and Nasdaq only
  adds to it.
- `/api/coverage` hides security functions with no data. The bar only ever adds
  functions while an answer is incomplete; it never starts with all of them.
- `usTreasury` in `lib/bond-ratings.ts` is kept by hand: update it on an agency action.
  Yahoo's `us_government` bucket is an overlapping sector share, not a rating.
- Issuer debt ratings are quoted from SEC filings with date and quote. The
  coverage-based estimate is a separate field and never shown as an agency rating.
- **Supply-chain links (SPLC) carry an `origin`.** A `web` link survives only when its
  cited result's title or snippet names the counterparty. Results are billed once,
  then cached per SEC filer and shared by every user, so nothing user-specific may
  enter them.

## Universe

- `activeUniverse` (`lib/universe.ts`) is the one universe behind every board that lists
  stocks, and the assistant. A saved filter without `region` means `us`.
- **A new board filters with `useScope` and ends with `ScopeNote`**
  (`components/markets/universe-scope.tsx`), and its function goes in `universeMonitors`.
  A board that hides rows silently reads as missing data.
- Finviz's groups (`components/macro/groups.tsx`) cover the whole market and ignore the
  universe on purpose; Sectors keeps the two apart with one switch.
- A monitor code is one to five letters: `dashboardSchema` drops anything longer, so the
  link and the assistant would open nothing. Give longer names as aliases.
- Compare symbols through `tickerKey`: sources write a share class as BRK.B, BRK/B or
  BRK-B.
- **ETFs have their own criteria**, `filter.etf` (`lib/fund-filter.ts`): the rest describe
  companies and never touch a fund. A new one is a line in `fundFields`, and the screener,
  the filter window, the chips and `screenEtfs` pick it up. A field a
  source lacks is null, and a bound on it leaves the fund out.
- **European categories, and the US ones Yahoo lacks, are Jev's reading of the fund's
  name** (`lib/fund-class`) against Morningstar's list. They carry `categoryEstimated`
  and must look different from published ones. Changing the list or its wording needs a
  new cache key, or old answers stay.
- European rows are those with a `currency` and `rate`; their caps are already in USD and
  `usdPrice` converts the price. They have no SEC ratios. A dual-listed company counts
  once, at home. European ETF sizes are the share class's, from
  Xetra's monthly file: Yahoo omits the currency of its own.
- Group returns weigh by market cap at the start of the window, not today's.

## Positions and P&L

- **Shorts are signed quantities.** Merge books with `bookPositions`, never by symbol, and
  divide by gross exposure, never net. `cover` cannot cross zero. Borrow fees are shown
  but never deducted. Compute scripts get shorts in `shorts`, apart from `positions`, so
  older signals still read what they were written for.
- **Day P&L is the session's P&L, not change times shares.** Fills in the session count
  from their fill price, and positions closed in it still count, so callers quote
  recently closed ones too (`quotedSymbols`). Every caller of `valuePosition` and
  `activeToday` must pass `bookDay`, or a listing whose market has not opened yet
  repeats yesterday's move.
- Yahoo rounds FX to four decimals, so a pair below 1 is read as the inverse of the pair
  above 1. Every FX consumer goes through `resolveFxRates`. Pence are handled by
  `unitFactor`.
- Portfolio analytics run on the book's largest currency only and must name what they
  leave out. Rebalance plans never trade.
- **The workspace PUT rebuilds each book from id and name.** Pass any new user-owned book
  field through there, as `targets` is. It never accepts new signals; drift alerts are
  created through `POST /api/portfolio/drift`.

## UI

- The price chart (`components/chart`) is its own SVG renderer: panning and hovering must
  not re-render the candles. The assistant changes the open chart with `openView`, which
  saves nothing; `updateSettings` changes the defaults.
- The command line takes unmodified keys from anywhere. Shift-letters belong to the chart
  tools and Alt to the panel tabs.
- Profile pictures are stored here, not in the identity's `image`: a data URL there would
  ride in every session read and ID token. Name, password and two-factor link to deniz auth.
- One-click alert channels (`lib/notify/connect.ts`) tie the approval to the user with a
  one-time state, so callbacks work without the session cookie. The Telegram bot token is
  copied into each channel's sealed config: rotating it means everyone reconnects.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
