<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Stockwatcher

Moved in from the standalone `denizlg24/stockwatcher` repo on 2026-11-26 with
its history (`git subtree`). Product truth is `PRODUCT.md`, the visual system
`DESIGN.md`; operator detail (env, OIDC client, IBKR, alert channels) is in
`README.md`.

- **Not single-user.** Its users are the owner's father and anyone the tenant
  admits, signed in through a deniz auth *tenant* client, so the root
  "no explanatory copy" rule does not apply here. Tenant tokens never carry
  `superuser`; `/admin` is gated by `STOCKWATCHER_ADMIN_SUBJECTS` instead.
- **No workspace dependencies on purpose.** It talks to deniz auth over plain
  OIDC (`openid-client`), not `@denizlg24/auth`, and to the markets relay over
  its public WebSocket/HTTP contract. Keep it that way unless there is a reason
  to couple its release to `packages/*`.
- **`node:sqlite` backs preview workspaces**, so `next build` must run under
  node. The Dockerfile copies bun in only as the installer and builds with
  `bun run`, which hands `next`'s node shebang to the node on PATH. Do not
  switch the build stage to an `oven/bun` image.
- **Production state is Postgres** (Forge resource binding `DATABASE_URL`,
  `REQUIRE_DATABASE_URL=1`); the app creates its prefixed tables on first
  connection. SQLite under `/app/data` is container-local and only serves
  `DEMO_MODE` previews.
- **Background work runs on the worker when one is deployed.**
  `STOCKWATCHER_WORKER=1` on web (with `DATABASE_URL`) sends compute runs —
  the QuickJS sandbox and its data load — to the `stockwatcher_jobs` queue
  (`lib/jobs`: `FOR UPDATE SKIP LOCKED`, 60 s leases, two running jobs and
  at most five queued per user, dead-letter after two attempts; an identical
  request within five minutes reuses the first one's result) and turns off the
  in-process schedulers. The worker (`Dockerfile.worker`, one bundled file
  built by `scripts/build-worker.ts`, `/healthz`) runs the jobs plus the
  schedules: alerts every two minutes (`ALERT_MONITOR=1`), IBKR Flex every 30
  (`BROKER_SYNC`), run and job retention, and coverage warming for watched
  symbols every ten. A schedule fires once per period
  across every worker through a `stockwatcher_schedules` row, not a lock.
  Without the flag everything stays in-process in each web container, as
  before. The worker bundle must not import Next (`lib/auth`, `lib/admin`):
  the build fails if it does. Check it with `bun run worker:build && bun
  --env-file=.env.local scripts/worker-e2e.ts`.
  The time budgets nest, so change them together: script 15 s, compute's data
  150 s, the web's wait on a job 210 s, the chat turn 540 s, a credit hold
  15 min. Scripts run on a worker thread (`lib/jobs/sandbox-thread.ts`): on
  the main one a long script stops the heartbeat and loses its lease. The
  chat stream writes a comment every 15 s of silence (`lib/sse.ts`), because
  Cloudflare drops a response that sends nothing for about 100 s.
- **Fundamentals come from the relay in batches.** `sec.facts` answers many
  companies per call and may answer some as pending; `loadFundamentals` asks
  again until its deadline and reports the rest as missing. Never fetch
  companyfacts per symbol (4 MB each): that is what timed out S&P 500 queries.
  Ready-made ratios for every filer are `fundamentals.metrics`: compute's
  `data.metrics`, EQS's Growth and Quality columns and `screenUniverse`,
  joined to the universe in `lib/universe-data.ts`. A null ratio means the
  company does not report it usably; do not show it as zero. Banks and
  landlords that tag no revenue total get one from its parts
  (`lib/revenue-parts.ts`, mirrored in the relay's `fundamentals/revenue.ts`:
  change both).
- **Lint is Biome at the root.** The override in `biome.json` turns off the
  a11y, `!important` and control-character rules the app's old ESLint config
  never enforced; tighten it as components are touched.
- **Playwright e2e is `bun run test:e2e`**, not `test`, so `turbo test` and CI
  skip it. It starts its own OIDC and Flex fixtures and a dev server on 3290.
- Dev runs on port 3013 (`just stockwatcher`). The tenant
  client needs `http://localhost:3013/auth/callback` registered for local
  sign-in; preview mode works without it.
- **Credits are a Postgres ledger, Stripe only takes the money.** Stripe never
  blocks usage, so `lib/billing/credits.ts` is the hard limit: reserve a hold
  before any model call, settle at the gateway's reported cost
  (`providerMetadata.gateway.cost`, a decimal string per step) after. Every
  new model call must go through `reserve` + `meter`, or it is free. Spend
  below a request (a tool that calls `generateText`) is added with
  `addScopedStep` inside `withCostScope`, and must call `guardScopedSpend`
  first. A chat turn is budgeted per step (`lib/billing/budget.ts`): the
  first reservation must cover an estimate of the first step, and before
  every further step (a `stopWhen` condition) and every scoped model call the
  hold is grown to cover spend so far plus the next step projected from the
  last; when the account cannot cover it the turn stops and the reply carries
  `metadata.stopped = "credits"`. One 14-step turn spent 472 credits on a
  5-credit hold before this existed (2026-11-27). Chat is prompt-cached:
  `chatRules` is a byte-stable rules block, the same for every user, carrying
  an Anthropic cache breakpoint that also covers the tool schemas (about 100k
  tokens together). What changes per turn (name, time, view, workspace,
  memories, tables) is `chatState`, which `withTurnState` (`lib/ai/history.ts`)
  puts inside the newest user message, never ahead of the conversation: as a
  system message it changed the prefix, and every turn paid to write the whole
  thread again. It also sets breakpoints at the ends of the last two finished
  turns; `gatewayOptions(userId, true)` adds the moving fourth, which is all
  Anthropic takes. `trimHistory` replaces large tool results older than four
  turns with a note, in steps of four turns, and `modelHistory` drops old
  messages twenty at a time, because each move costs one cache write. Anything
  per-turn added to the rules block silently turns every turn into a cache
  write. The one-hour cache was tried on 2026-12-26 and dropped: of 39
  production turns 3 came 5 to 60 minutes after the last and 14 later, so its dearer writes
  cost more than they saved. A cached step costs about 7% of an uncached one (53k-token fixed
  prompt: $0.134 written, $0.009 read). Brief and filing extraction are
  one-shot and stay uncached on purpose. Plan:
  `docs/internal/plans/035-stockwatcher-multi-user.md`.
- **The assistant's tables live on the server, not in its prose.**
  `createTable` and `updateTable` (`lib/ai/table-tools.ts`) fill columns from
  the field catalogue (`lib/ai/table-fields.ts`, each source read once for all
  symbols), a formula over other columns, a compute script, or given values
  with a source. `changeTable` in the pure `lib/data-table.ts` is the only way
  one changes, and it drops nothing the change does not name; before it the
  model retyped 26 rows of markdown per added column and lost columns to make
  room (2026-12-26). A table is stored only as tool output in its thread:
  `tablesIn` reads the newest version of each back from the messages and
  validates it, since they come from the browser. The model gets only the
  changed columns back; the UI collapses older versions. A report section takes
  a `tableId`. Add a figure people compare to `tableFields` rather than as
  another per-symbol tool. `bun scripts/assistant-e2e.ts` replays that
  conversation against a running preview with `DEMO_AI=1`, for about a dollar.
- **The audit log (`/admin`) keeps cost, cached tokens and clipped tool inputs
  per run.** A tool that returned `{ error }` counts as failed there. Runs
  before 2026-12-26 take their cost from the credit ledger.
- **Billing is Stripe Managed Payments: Stripe is merchant of record.**
  Polar refused the account (its terms bar market research) in November
  2026; old `polar:` ledger rows stay valid and untouched. Checkout Sessions
  carry `managed_payments: { enabled: true }`, so Link is the seller: Stripe
  computes and remits tax, emails receipts and invoices, fights disputes,
  answers payment support (and may refund within 60 days without asking), and
  keeps the buyer's payment methods and billing address in their Link
  account. That is why the session sends no `automatic_tax`,
  `tax_id_collection`, `invoice_creation`, `customer_update`, payment-method
  or statement-descriptor parameters: Stripe refuses them. Packs are active
  one-time prices with `metadata.credits` on products with an eligible tax
  code (`packTaxCode`, `txcd_10105001`) (`lib/billing/stripe.ts`, cached as
  `stripe-packs:v1`, created by `scripts/stripe-setup.ts` from
  `lib/billing/packs.ts`). Checkout is embedded (`ui_mode: "embedded_page"`,
  `redirect_on_completion: "if_required"`) on its own page,
  `/purchases/checkout?pack=<price id>`, beside an order summary; the
  browser opens the session there (never on render, so a prefetch creates
  none; an abandoned session just expires) and completion returns to `/purchases?checkout=<id>`, the
  same path a redirect takes. It cannot be built on Elements:
  Managed Payments refuses Elements with Checkout Sessions (`ui_mode:
  "elements"`) and Payment Intents integrations, so the form stays Stripe's
  as long as Stripe is merchant of record (decided 2026-12-01). The webhook
  (`lib/billing/webhook-core.ts`, dependencies injected for tests) grants
  `stripe:session:<id>` only when the session is paid or a promotion code
  made it free, and reverses refunds proportionally to `amount_refunded`
  against the charge amount under `stripe:refund:<session>:<amount>`, so the
  tax on a charge never skews the share. Disputes are Stripe's to
  fight but the money still moves, so `charge.dispute.funds_withdrawn`
  reverses the whole pack (`stripe:dispute:<id>:withdrawn`) and
  `funds_reinstated` brings the order back to its refunded share. A refund
  can never reverse a pack a promotion code made free (`amount_total` 0).
  Only the webhook grants: the page polls `/api/billing/session`, which
  returns Stripe's state plus whether `stripe:session:<id>` is booked, and
  the pure `lib/billing/arrival.ts` decides the message. `no_payment_required`
  is a success ("Promotion applied, nothing was charged"), only `expired` is
  a failure, and an unreadable status is answered from the ledger, never with
  "nothing was charged". Session ids are `cs_test_…`/`cs_live_…`, so
  `stripeId` allows underscores; a stricter pattern made every poll a 400 and
  every 100%-discount purchase read as failed (2026-12-01). Billing lives at
  `/purchases` (sidebar Account group, avatar menu): balance, packs
  (each linking to its checkout page), the purchase history (`lib/billing/portal-core.ts`:
  ledger purchases joined to invoices and receipts, free packs marked, refund
  state and eligibility: a paid Stripe pack within 14 days not fully
  reversed), documents in a dialog with invoice PDFs streamed through
  `/api/billing/invoices/[id]`, saved cards (Payment Element over a
  server-created SetupIntent; the default is removed only when confirmed),
  billing details (name, email, phone, address on the Stripe customer), usage
  and the credit history. `/account` keeps profile, security and MCP tokens
  and a balance row, and forwards `?checkout=` to `/purchases`. Cards and
  details are cached a minute (`stripe-portal:v2:<customer>`) and dropped on
  every change and on `customer.updated` / `payment_method.*` webhooks. Under
  Managed Payments Link also keeps cards in the buyer's Link account; which
  of the customer's saved cards Checkout offers is Stripe's call, and
  whether an invoice takes the customer's address or the one entered at
  Checkout, have not been checked against live Checkout; the page promises
  neither and points at link.com for Link's cards. Every route goes through
  `billingGuard` (`lib/billing/route.ts`: same origin for writes, no
  previews, `allow` rate limit) and resolves the customer from
  `stockwatcher_stripe_customers`, never from the request. A customer deleted in Stripe is forgotten
  (`customer.deleted`, or the first checkout or history read that finds it
  gone) and re-created on next need.
- **Routines are scheduled chat turns.** `workspace.routines` holds a prompt
  and a daily/weekly/monthly local-hour schedule (`lib/routines.ts`, IANA
  zone, monthly days capped at 28). `lib/routine-runner.ts` runs them every
  five minutes wherever `ALERT_MONITOR=1` runs (worker schedule `routines`,
  or in-process without a worker), one per user per tick, three per tick.
  A run is claimed by writing `lastRun` through the workspace revision before
  the model is called, so two containers or a redeploy never answer one slot
  twice; a slot missed by downtime runs once, slots missed while paused are
  skipped (`resumedAt`). The turn is chat's: the same instructions plus a
  "nobody is watching" system block, the same per-step credit budget, metered
  as `source: "routine"`, minus the tools that drive the UI or wait for an
  answer. The answer is saved as a thread and delivered like a signal, with
  a `/?thread=<id>` link the dashboard opens in the assistant. Routine runs
  are not in the admin chat-runs log: `recordRun` lives in `lib/admin`, which
  the worker bundle must not import. `bun --env-file=.env.local
  scripts/routines-e2e.ts` runs one for a throwaway user against the real
  gateway (a few cents).
- **Per-user gateway keys are a backstop, not the meter.** With
  `VERCEL_API_TOKEN` and `AI_GATEWAY_TEAM_ID`, the Stripe webhook creates a
  user's own AI Gateway key on their first purchase (name is a hash of the
  user id, team-attributed, sealed at rest) and re-fits its budget after every
  purchase or refund to all credits ever granted at cost plus $0.50, refresh
  `none`. Chat and the daily brief then run on that key (`modelsFor`); a 402
  `quota_for_entity_exceeded` reaches the client as out-of-credits. Supply-chain
  extraction stays on the app key: its results are cached and shared across
  users.
- **The news wire is `lib/news`, not Yahoo alone.** `companyNews` fans out to
  SEC EDGAR submissions (8-K/6-K items, Form 4), PR Newswire and Business
  Wire feeds (matched by `(NASDAQ: SYM)` tags), Finnhub (`FINNHUB_API_KEY`),
  Yahoo, Google News RSS and GDELT, caches each source fetch in
  `stockwatcher_news_cache` (in memory on SQLite), answers within 9 s with
  what arrived, and merges one story per event (`dedupe`: canonical URL or
  75% headline-word overlap; the filing or wire keeps the headline). A failing
  source sits out five minutes. GlobeNewswire and Reddit refuse server
  requests and are left out; GDELT allows one request per five seconds.
- **Every market-data fetch goes through the markets relay.** Stockwatcher
  calls no publisher itself: Yahoo, FRED, Treasury, SEC, FINRA, IBKR, CFTC,
  Congress, FEC, USAspending, news feeds, Fear & Greed, French factors, MOEX
  and the Nasdaq calendar are relay datasets (`apps/markets-relay/src/data`,
  `GET /v1/data/<dataset>`), and the relay archives what it fetches in its
  own Postgres. Here, `GET /api/alt?dataset=<name>` is a thin proxy
  (`lib/relay-datasets.ts` `relayDatasetResponse`), server code calls
  `relayDataset<T>()` or the typed wrappers in `lib/alt/remote.ts`, and
  `lib/market.ts`, `lib/sec-data.ts`, `lib/fred.ts`, `lib/treasury.ts` and
  `lib/news` keep their transforms but source raw JSON from the relay.
  `lib/alt` keeps only the client-safe wire types (`*types.ts`,
  `sec/schemas.ts`, `remote.ts`). The relay has no workspace link to this
  app, so a type a dataset returns is duplicated here: change both. Errors
  keep the relay's status and message as `AltUnavailable`. Domain notes
  (entity matching, rationed downloads, licences, keys such as
  `FEC_API_KEY`, the LDA/Senate/USPTO outages) moved to the relay README with
  the code. 13F reports keep every position, roughly 0.7 MB a filing in the
  relay's store.
- **Caches live in Redis, not process memory.** `lib/redis.ts` (ioredis,
  `REDIS_URL` bound from the Forge `redis` resource `stockwatcher`) gives
  `remember`/`cacheGet`/`cacheSet` and a fixed-window `allow` limiter shared
  by every container and the worker: relay responses (`relayGet`, keyed by
  URL for the call's `revalidate`), coverage, RELS results, the assistant's
  bars and quotes, model rates, Stripe packs, news-source cooldowns, and the
  MCP, enquiry and test-message rate limits. The pi-cloud Redis account may
  only touch `proj_stockwatcher:*`; `REDIS_KEY_PREFIX=proj_stockwatcher` is
  set on the target and ioredis prepends it, so never build a key with the
  prefix yourself. Without `REDIS_URL`, or while Redis is down, everything
  falls back to process memory rather than failing.
- **Commodities and Bonds are sidebar views; short data is the `SI`
  function.** Both views keep their section in the dashboard state's `fn`
  (`#commodities?fn=CURVE`, `#bonds?fn=AUCT`). Futures curves are quotes for
  individual contract months (`CLF27.NYM`, built by `lib/futures.ts` from each
  product's listed months), CFTC positioning is the relay's `cot.*` datasets
  (disaggregated report for commodities, Traders in Financial Futures for
  Treasury futures, three years in one Socrata read cached six hours), the par
  curve is Treasury's CSV (`treasury.curve`) and auctions come from
  TreasuryDirect, not Fiscal Data, whose auctions table runs about six weeks
  behind. FRED panels read the relay's `fred.series` dataset: its older
  `/v1/macro` only serves its own catalog and 404s on ICE BofA, TIPS and OECD
  ids. The relay's `shorts.*` datasets join FINRA consolidated short interest
  (twice monthly; the whole exchange-listed table per settlement date, about
  13k rows, cached forever), IBKR's stock-loan file (fee, rebate, lendable
  shares; FTP only, so the relay carries a minimal passive FTP client), SEC
  fails-to-deliver (half-month zips, fails under $10k dropped) and Nasdaq's
  Reg SHO threshold list. IBKR publishes no history (its FTP holds only the
  current files, and iBorrowDesk, the one free archive, refuses automated
  clients), so the relay's `data:ibkr-borrow` collector appends every snapshot it sees into
  first-letter documents (`ibkr-borrow-history`): each fee change or 5% move
  in lendable shares for two weeks, then one closing point per day, 120 days.
- **Empty security functions are hidden.** `GET /api/coverage?symbol=` runs
  each function's sources once (`lib/coverage.ts`, named row fields per
  dataset, 12 s per source) and the function bar drops the ones that failed
  or came back empty. The bar never starts with everything: it paints the
  browser's last answer or `predictCoverage` (by asset type), and functions
  are only added while an incomplete answer is polled. The server answers
  from Redis at once and refreshes in the background after six hours; a
  first-ever answer returns within 1.2 s marked incomplete. The PAC probe spends FEC quota, so a missing
  `FEC_API_KEY` hides PACS once DEMO_KEY runs out.
- **One-click channels need their provider apps.** Telegram, Discord and
  Slack connect through `lib/notify/connect.ts`: a one-time state in
  `stockwatcher_connect_states` (15 minutes, consumed on use) ties the
  approval back to the user, so the callbacks work without the session
  cookie. Telegram uses one Stockwatcher-owned bot (`TELEGRAM_BOT_*`,
  webhook at `/api/alerts/telegram/webhook` guarded by
  `TELEGRAM_WEBHOOK_SECRET`, set once with `scripts/telegram-setup.ts`); its
  token is copied into each channel's sealed config, so rotating the bot
  token means reconnecting. Browser push is the `push` channel kind
  (`web-push`, VAPID keys, `public/push-sw.js`). Each is hidden in the UI
  while its env is missing; the manual paths stay.
- **`/account` owns the profile picture; deniz auth owns the rest.** The
  picture is a 256 px square the browser crops and encodes (WebP, JPEG on
  Safari), capped at 256 KB, sniffed by magic bytes and stored in
  `stockwatcher_profile_pictures` (`profile_pictures` on SQLite); it is
  served only to its owner at `/api/account/picture?v=<updated ms>`,
  immutable per version. The identity's `image` was not used: the API has
  no upload path, and a data URL there would ride in every session read and
  ID token. Name, password and two-factor link out to deniz auth
  (`DENIZ_AUTH_APP_URL`, default `https://auth.denizlg24.com`) with
  `client_id` and a `returnTo` on `APP_URL`, which deniz auth verifies
  against this client's registered redirect origins before drawing "Back to
  Stockwatcher". The name is captured at sign-in, so a change shows after
  the next sign-in.
- **The command line takes keys from anywhere.** An unmodified letter, digit
  or `^` pressed outside a field, menu, combobox or modal opens it seeded with
  that key; `/` and `⌘/Ctrl K` open it empty, showing recent commands, the
  on-screen security's functions and jump targets. Shift-letters stay with the
  chart tools and Alt with the panel tabs. Matching (`suggestFunctions` in
  `lib/terminal.ts`) ranks code, alias, then label words, so `RISK` finds PRSK.
- **The portfolio cockpit is `lib/portfolio-analytics.ts`, pure and shared**
  by the Portfolio view's Overview and Rebalance tabs, the desk's Catalysts
  widget, and the assistant/MCP tools `getPortfolioAnalytics` and
  `planRebalance` (`lib/ai/book-data.ts`). Per-holding reference data (sector,
  country, beta, forward P/E, yield, ex-dividend and next earnings dates,
  52-week range, moving averages) comes from `lib/holding-profiles.ts` over the
  markets relay, at `/api/profiles` for the browser. Analytics run on the
  book's largest currency only and name what they leave out. Model weights live
  on the book (`books[].targets`, percent by symbol) and survive an IBKR sync;
  a plan never trades by itself, and in whole-share mode it trims buys so it
  never spends cash it does not have. `PA`, `REBAL` and `TRAN` deep-link the
  tabs (`portfolioTab` in the dashboard state).
  Compute requests take `portfolio: true`: `withPortfolio`
  (`lib/ai/compute-portfolio.ts`) replaces it with the user's books,
  positions and targets as `data.portfolio`, plus quotes for every held
  symbol, for the assistant's compute tool and for signals (the monitor
  resolves it with the signal's owner). Drift alerts are signals whose code
  `lib/drift-signal.ts` generates from a book id and band, created through
  `POST /api/portfolio/drift`, because the workspace PUT never accepts new
  signals. That PUT rebuilds each book from id and name, so any new
  user-owned book field must be passed through there (as `targets` is). The Overview's performance
  panel is `/api/performance`: `portfolioHistory` with `full: true` (every
  trading day, unsampled, so daily returns chain) against a benchmark's
  adjusted closes, through `performance()`.
  Active sector weights compare the book with the S&P 500 cap-weighted from
  each constituent's relay market cap (`lib/benchmark-sectors.ts`, about 500
  cached relay calls, computed once a day into the extract cache; batch
  quotes carry no market cap). GICS names in `data/sp500.json` are mapped to
  Yahoo's, which holdings use.
- **Day P&L is the session's P&L, not `change × shares`.** `valuePosition`
  splits each position at its quote's `session` (the exchange-local date,
  from Yahoo's `gmtoffset`; UTC for MOEX): fills dated on or after it count
  from their fill price, sales to their sale price, and a position closed in
  the session still carries its P&L, so every caller quotes positions closed
  in the last week too (`quotedSymbols`, `activeToday`). The day's percent is
  over `dayBase`, the previous close's value plus the session's purchases.
  `baseValuation` takes `previousValue`/`netFlow`/`dayBase` per currency and
  values the start of the session at the previous FX rate, the session's
  trades at the live one. Fills carry dates, not times. A book's day is
  `bookDay` over its quotes: the latest session any of its exchanges has
  opened (24-hour markets excluded by Yahoo's live `currentTradingPeriod`,
  carried as `Quote.market`). A listing whose session predates it reads zero
  from its current price, so the day starts at 0 at the first open and holds
  through the last close; every caller of `valuePosition`/`activeToday` must
  pass it. Live ticks outside `Quote.market` are dropped, and the first tick
  of a new session restarts the quote's day. `lib/exchanges.ts` only drives
  the clocks; KRX closes at 15:00 since late 2026. The Performance
  panel's `1D` window is `/api/portfolio/intraday` (`lib/portfolio-intraday.ts`):
  5-minute bars per holding, at most 60 symbols, ending exactly at the
  headline day change.
- **Bond ratings on the Bonds board.** Treasury yields and futures carry the
  issuer's rating (`usTreasury` in `lib/bond-ratings.ts`, hand-kept: update
  it on an agency action). Bond funds show the value-weighted average of
  Yahoo's `topHoldings.bondRatings` buckets to the notch
  (`/api/bonds/ratings`, relay `yahoo.summary`, six hours); its
  `us_government` entry is an overlapping sector share, never a rating.
- **SPLC merges five sources into one `Link` list, each tagged `origin`.**
  `filing` (the company's latest 10-K/20-F/40-F, model-extracted, verbatim
  quotes), `reverse` (other filers naming it, verified one by one),
  `government` (USAspending obligations by agency, as customers) and `peers`
  (Yahoo's similar companies, kept only in the same industry or sector) need
  no model and come from `context()`; `web` is `webResearch()`: the model runs
  Perplexity searches, a second call extracts relationships from those results
  only, and a link survives only when its cited result's own title or snippet
  names the counterparty, which becomes its quote. Web research is billed,
  cached per SEC filer (`web:v1:<ticker>`) and shared; reading the cache is
  free. Any listing resolves to its SEC filer through `filerFor` (ASML.AS →
  ASML's 20-F, 7203.T → TM by name). Users hide links into
  `workspace.hiddenLinks` (`owner|role|ticker-or-name`); notes are `origin:
  "note"`. Pure helpers live in `lib/supply-web.ts`.
- **Valuation is unit-aware and FX reads the precise direction.**
  `valuePosition` converts a pence quote for a pound position (`unitFactor`
  in `lib/fx-rates.ts`) instead of leaving it unpriced, and the Net value
  names any position still unpriced. Yahoo rounds FX to four decimals, so a
  pair below 1 (JPYUSD=X 0.0063) is read as the inverse of its pair above 1
  (USDJPY=X); every FX consumer, FXC included, goes through
  `resolveFxRates`.
- **`/mcp` is the users' MCP server, authenticated by personal access
  tokens.** `/account` creates `swk_…` tokens (sha256 at rest, shown once,
  `read` or `write`, ten per user); `app/mcp/route.ts` resolves the bearer,
  rate-limits 120 requests a minute per token and container, and serves
  `lib/mcp/server.ts`, which re-exposes an allowlist of the assistant's own
  tools through `@modelcontextprotocol/server` (stateless, one server per
  request). Tools that run a model (the security profile's supply-chain read,
  web search) or drive the app's UI are left out, because they would bypass
  credits or mean nothing outside the app; add a tool to the allowlist only
  if it is neither. `scripts/mcp-e2e.ts` checks it against a running app.
  OAuth for claude.ai connectors needs a tenant MCP resource in `apps/api`
  first.
- **Shorts are signed quantities.** Ledger sides are `buy | sell | short |
  cover`; `cover` cannot cross zero and one symbol can be long in one book
  and short in another. Quantity, cost and value come out negative for a
  short, so merge books with `bookPositions`, never by symbol, and divide by
  gross exposure, never net. An exposure bucket's `weight` is its gross share
  and `net` subtracts shorts; `activeWeights` compares `net` with the
  benchmark. IBKR sync imports short stock, options stay "not tracked".
  Borrow fees are shown but never deducted from P&L. Compute scripts keep
  longs in `positions` and get shorts in `shorts`, so older signals still
  read what they were written for. Watchlist entry prices are not
  split-adjusted.
- **Markets & sectors runs on one universe.** `lib/universe.ts` filters the
  relay's `universe.stocks` snapshot (US stocks above $300M) through
  `/api/universe`; `workspace.universes` holds saved filters,
  `activeUniverse` the one LIST, SECT, OFLO, EQS and the assistant's
  `screenUniverse` / `getSectorPerformance` use, and with none it is both
  regions, $2B and up. A filter's `region` is `us` unless set, so universes saved before
  Europe was covered stay American; `universe.europe` rows are the ones with a
  `currency` and `rate`, their caps are in USD and `usdPrice` converts the
  price. SEC ratios do not exist for them. With both regions a dual-listed
  company counts once, at home. European ETFs (`ETFS`, `/api/funds`) are a
  list of their own: no fund size, because Yahoo gives it without saying in
  which currency, and the kind is read from the name. Group returns weigh
  each stock by its market cap at the start of the
  window, not today's.
- **The price chart is its own SVG renderer** (`components/chart`), not
  recharts: panning and hovering must not re-render the candles. The bar size
  is `settings.chart.interval`; `auto` takes the densest the range supports
  (`lib/chart-interval.ts`), and a size the range cannot serve falls back
  without being forgotten. The assistant changes the open chart with
  `openView`'s `chart` field, which saves nothing; `updateSettings` changes
  the defaults.
- **Every new feature ships with a changelog entry and a GIF-style clip**, in
  the same PR: add it to `lib/changelog.ts`, add a scene to
  `scripts/changelog-media.ts` and film it (`bun scripts/changelog-media.ts
  <scene>` against a running dev server; needs ffmpeg). Clips are silent looping
  MP4s with a JPG poster, which are smaller and sharper than GIF files. A still
  is enough only when nothing moves; fixes and small changes go in `also`.
- **What's new is `lib/changelog.ts`.** Newest release first. A new release id
  opens the window once for everyone who has finished the tour
  (`workspace.changelogSeen`); after that it is in Settings, HELP and
  `WHATSNEW`. The clips
  and stills come from `scripts/changelog-media.ts`, filmed with the preview
  account: `public` and this repository are open to anyone, so IBKR's
  live screens may be described under `ibkr` but never pictured.
- **Option volume has no side.** OFLO and OMON rank contracts by
  volume, volume over open interest and premium (volume x mid x 100). Yahoo
  has no trade tape, so nothing built on it may say buying, selling or sweeps. IV
  history before the relay's own archive comes from AlphaQuery (about three
  months) and Cboe's index files: show the rank's sample length.
- **Option trades come from the owner's own data plans.** The Trades views (OMON, OFLO,
  the contract window) read the relay's `options.tape*`, bought from ThetaData
  on a personal plan, or for one contract at a time from the owner's IBKR login.
  The owner chose on 2026-12-26 to share them with everyone who signs in, while
  that is the family and nothing is sold: revisit it before either changes. Every route that
  can name a relay dataset must ask `mayReadDataset` (`lib/licensed-data.ts`),
  which refuses only the anonymous preview; the assistant has no
  tool for them. "Bought" means at or above the ask, never that a position was
  opened. Net premium leaves out multi-leg orders. The contract window needs
  `IBKR_GATEWAY` or `THETADATA_URL` on the relay; the ticker and market views
  need ThetaData and stay hidden without it. `bands` splits one contract's
  premium from the ask to the bid; `bandOf` in `lib/option-trades.ts` mirrors
  the relay's `tape/bands.ts`, so change both.
- **The live IBKR feeds can be off.** `components/ibkr`
  (BOOK, BNDS, Markets' LIVE, Bonds' GOVS) and the contract window's live
  header read the relay's `ibkr.*` datasets, open to the same accounts as the trades. Their
  codes sit in `ibkrFunctions` and `ibkrMarketTab`, outside the lists the
  landing page, help and suggestions read; anything that names them asks
  `useIbkr()` first, and one opened without access falls back to the view's
  default. A null bid and ask means nobody is quoting: show the previous close
  as such, never as a price.
- **Options analytics are pure and shared.** `lib/options-analytics.ts`
  (gamma profile, expected cone, smile fit, implied distribution) and
  `lib/option-strategy.ts` (legs, payoff, odds) run in the browser and in the
  assistant's `lib/ai/options-analysis-tools.ts`. Dealer exposure assumes
  dealers long calls and short puts: always label it an estimate. Changes in
  IV and open interest compare with the relay's last archived chain, and
  `comparedWith` is null (columns hidden) until one exists. IV history has
  three forms: by horizon (`options.history`), one expiry and one contract
  (`lib/options-history.ts`, solved from Yahoo's daily contract bars). Never
  splice AlphaQuery's series onto the archive's: they are measured
  differently and the join reads as a move.
- **Debt ratings are what issuers state in SEC filings** (term sheets, 10-K,
  10-Q), each with its date and quote; a statement older than three years
  stays in the history only. The coverage-based estimate is a separate field
  and is never shown as an agency rating. ETF flows are daily from SSGA and
  iShares, else monthly from N-PORT about two months behind.
