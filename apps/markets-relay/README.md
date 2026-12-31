# Markets data relay

The relay serves Yahoo Finance data through yfinance and economic observations through FRED, and it is the central fetcher and historical archive for all market data (see Market data layer). Web and desktop Markets screens use it through their existing admin API. Other apps can use the HTTP API from a trusted backend or open a WebSocket with a short-lived token minted by their backend.

## Run locally

```sh
bun install --frozen-lockfile --filter markets-relay
uv sync --locked --project apps/markets-relay/python
MARKETS_RELAY_TOKEN_SECRET=local-development-only bun run --cwd apps/markets-relay start
```

The public process defaults to port 3004. It starts a Python worker on loopback port 3014. Override these ports with `PORT` and `MARKETS_WORKER_PORT`. The existing dev Compose workflow also builds the relay. The web server uses the HTTP(S) origin of `NEXT_PUBLIC_MARKETS_RELAY_URL` by default. Set `MARKETS_DATA_URL` on the web server for a separate internal HTTP(S) origin.

## HTTP API

Send `Authorization: Bearer <token>` with each request. Set `MARKETS_DATA_TOKEN` on the relay and its backend consumers for a dedicated HTTP credential. It defaults to the WebSocket signing secret. Keep both credentials on servers. TypeScript apps can import `MarketDataClient` from `@repo/markets/client` for methods and response validation.

| GET path | Data |
| --- | --- |
| `/v1/search?q=Apple&limit=10` | Ticker and company-name search across exchanges and asset classes |
| `/v1/quotes?tickers=AAPL,BTC-USD` | Up to 200 snapshots with market timestamps and a list of missing symbols |
| `/v1/history/AAPL?resolution=1day&from=2025-01-01&to=2025-12-31&adjusted=true` | OHLCV with inclusive dates and minute through monthly resolutions |
| `/v1/instruments/AAPL` | Instrument metadata and company profile |
| `/v1/actions/AAPL` | Dividend and split history |
| `/v1/news/AAPL?limit=10` | Recent related headlines and publisher links |
| `/v1/financials/AAPL?statement=income&frequency=quarterly` | Fiscal periods and reported values for income, balance sheet, or cash flow |
| `/v1/stats/AAPL` | Valuation, profitability, trading, dividend and fundamental statistics. Ratios are fractions and missing values are null |
| `/v1/analysts/AAPL` | Recommendation, price targets, rating trend, and the latest 25 upgrades and downgrades |
| `/v1/holders/AAPL` | Ownership breakdown, top institutions and funds, and recent insider transactions |
| `/v1/earnings/AAPL` | Next earnings date with estimates and up to 12 reported quarters with surprise as a fraction |
| `/v1/movers?list=gainers&limit=25` | Day gainers, losers, or most active symbols. `percent` is in percent units (5.2 = +5.2%) |
| `/v1/people/AAPL` | Company officers with age, birth year and pay, plus governance risk scores |
| `/v1/peers/AAPL` | Yahoo's similar symbols with scores, plus sector and industry |
| `/v1/macro` | FRED series catalog with units and frequency |
| `/v1/macro/CPIAUCSL?from=2020-01-01` | Dated economic observations |

History resolutions are `1min`, `5min`, `15min`, `30min`, `1hour`, `1day`, `1week`, and `1month`. Yahoo limits intraday history by resolution. Daily and longer bars use the exchange calendar date at midnight UTC. Intraday bars use the actual UTC timestamp. With `adjusted=false`, history uses Yahoo's Close and OHLC fields, which can still reflect stock splits. Financial statement values retain Yahoo's original reporting units and field names. The paper-trading ledger reads the same data through web's Mongo cache, storing raw and adjusted daily bars side by side.

The HTTP service marks expired results served during an upstream failure as stale. The health endpoint `/healthz` reports worker readiness and the current streaming connection state. Yahoo market-data timing depends on the exchange and instrument. FRED observations follow the publisher's release schedule and can be revised.

## Personal data archive

The relay can also collect datasets whose free sources are non-commercial or forbid redistribution into its own Postgres database, so history accrues for the owner's personal use. Stockwatcher reads the wsb, play and flights endpoints (`apps/stockwatcher/lib/alt/archive`); the endpoints sit behind the same data token. With `MARKETS_ARCHIVE_DATABASE_URL` unset the archive is off and the relay behaves as before. `/healthz` reports `archive: { enabled, ready }`.

Collectors, each on its own jittered interval with failure backoff (capped at six hours) and one run in flight at a time:

| Collector | Source | Interval | Tables |
| --- | --- | --- | --- |
| `wsb` | ApeWisdom `wallstreetbets` and `all-stocks`, page 1 | 15 min | `archive_wsb` |
| `play` | Google Play store pages for about 55 ticker to package ids | checked every 3 h, one row per package per UTC day | `archive_play` |
| `flights` | FAA registry owners matched to listed companies (daily at most), then adsb.lol positions, OpenSky anonymous as fallback | registry 6 h check, positions 3 min | `archive_faa_registry`, `archive_flight_positions`, `archive_flights` |
| `feargreed` | CNN Fear & Greed graphdata | 15 min during the US session, hourly otherwise | `archive_fear_greed`, `archive_fear_greed_daily` |
| `data` | The market data layer's warmers (`data:<name>`: IBKR borrow, FINRA short interest, CFTC, Treasury auctions, …) | per warmer | `data_documents`, `data_versions` |

Tables are created on startup and are append-only with natural keys. `archive_collector_state` holds each collector's last run, success and error, and a restart waits out the remaining interval instead of refetching. `feargreed` stores a snapshot only when CNN's score or source timestamp changes, and upserts the daily history it returns on every run.

Flights are derived, not copied: an aircraft reported on the ground and then airborne opens a flight, and a ground fix closes it. A flight whose aircraft goes quiet for 30 minutes closes at the last position heard with `arrival_observed = false`, and one first seen airborne has `departure_observed = false`. Positions are stored on state changes and every five minutes while airborne. Aircraft that only appear as Mode S without a position are not stored. The FAA zip is read over HTTP range requests by `python/zip_member.py` (standard library only), so nothing large touches the read-only filesystem or tmpfs. Owner patterns are in `src/archive/flight-companies.ts`; Amazon is limited to fixed-wing aircraft because most of its registrations are drones, and NetJets is left out on purpose.

Read endpoints, all `GET`, bounded by `limit` (default 500, at most 5000) and newest first:

| Path | Parameters |
| --- | --- |
| `/v1/archive/status` | Per collector: last run, last success, last error, failure streak, row counts |
| `/v1/archive/wsb` | `ticker`, `from`, `filter=wallstreetbets\|all-stocks`, `limit` |
| `/v1/archive/play` | `ticker`, `from`, `limit` |
| `/v1/archive/flights` | `ticker`, `from`, `icao24`, `view=flights\|positions\|registry`, `limit` |
| `/v1/archive/fear-greed` | `from`, `view=snapshots\|daily`, `limit` |

Setup on the Pi:

```sh
docker exec -i deniz-cloud-postgres-1 psql -U admin -d denizcloud -c 'CREATE DATABASE markets_archive'
```

Then add to `/opt/markets-relay/.env.markets` and redeploy the relay:

```sh
MARKETS_ARCHIVE_DATABASE_URL=postgres://user:pass@host.docker.internal:5433/markets_archive
# optional: comma-separated subset of wsb,play,flights,feargreed,data (default all)
MARKETS_ARCHIVE_COLLECTORS=
# optional: replace the Play app list; inline JSON or a path readable in the container
# [{"ticker":"META","package":"com.facebook.katana"}]
MARKETS_ARCHIVE_PLAY_APPS=
```

The compose service maps `host.docker.internal` to the host gateway, which is how the container reaches Postgres published on host port 5433. If the database is down at boot the relay retries every 30 seconds in the background. The Play and CNN sources are scraped and can change without notice; a page that no longer parses is recorded as a failure rather than as nulls. adsb.lol allows about one request per ten seconds, so the flight poll sends one request for up to 300 aircraft.

## Market data layer

The relay is the one place market data is fetched and archived. Stockwatcher calls no publisher itself; it reads these datasets.

`GET /v1/data` lists the datasets. `GET /v1/data/<dataset>?…` returns one as `{ data, source, asOf, fetchedAt, stale }`. Errors answer `{ detail, transient }` with the publisher's meaning kept: 400 for bad input, 404 for nothing to show, 503 for a source that is off, 502 for an upstream failure. The datasets cover:

- Short data (`shorts.*`: FINRA, IBKR stock loan, SEC fails-to-deliver, the Nasdaq threshold list).
- CFTC positioning (`cot.*`), Treasury (`treasury.*`) and FRED (`fred.*`).
- SEC 13F, N-PORT, DEF 14A and raw EDGAR (`13f.*`, `etf.holdings`, `comp.exec`, `sec.*`).
- Congress, FEC, USAspending, WARN, Wikipedia attention, App Store and Polymarket.
- The US stock universe (`universe.stocks`), issuer debt ratings (`ratings.issuer`), fund flows (`etf.flows`), implied volatility history (`options.iv`) and unusual option volume (`options.flow`); see below.
- Off-exchange volume, raw Yahoo (`yahoo.chart|spark|search|trending|summary|options`), news sources, Fear & Greed, Fama-French factors, MOEX and the Nasdaq earnings calendar.

### Social and calendars

The payload types mirror `apps/stockwatcher/lib/alt/social/types.ts` and `lib/alt/calendar/types.ts`: change both sides together.

| Dataset | Parameters | Sources |
| --- | --- | --- |
| `stocktwits.board` | none | Sentiment and message volume for five market gauges and the 30 trending tickers, rebuilt every 15 minutes |
| `stocktwits.ticker` | `symbol` | The same two indices by day, about 60 days. US tickers and crypto only |
| `stocktwits.posts` | `symbol` | The latest page of posts, kept for 10 minutes and never versioned, because people delete posts |
| `stocktwits.liked` | none | The day's posts with two likes or more, collected at each board build |
| `wsb.talk` | `symbol` (optional) | ApeWisdom's ticker page: share of positive comments and the words used most; without a symbol, the 40 most mentioned |
| `calendar.earnings` | `date` | Finviz, the 50 largest companies of a day, with results and the move that followed |
| `calendar.season` | none | Finviz's preview of the coming earnings season |
| `calendar.economic` | `date` | US releases for the week of a date |
| `calendar.dividends` | `date` | Ex-dividend dates. Finviz gives 50 rows and no second page, so several sort orders are read and joined; busy days are still partial |

`news.source?source=stocktwits` reads the Stocktwits newsroom. Requests to StockTwits are spaced two seconds apart, and a 403 or 429 stops all of them for 30 minutes: it refuses a client that sends a few hundred an hour. Warmers: `stocktwits`, `wsb-talk`, `earnings-season`, `news-stocktwits`, `funds-us`, `fund-groups`.

Yahoo names a fund's category and issuer only on that fund's profile, but can screen by them. `universe/fund-groups.ts` reads one profile, screens everything that shares its category or issuer, and repeats for the funds still unsettled. It runs weekly and takes a few minutes; until the first run ends both are null.

What a fund's quote leaves out comes from other publishers, joined in `universe/fund-extras.ts`. Each is null until its first read ends:

| Figure | Source | Refreshed |
|---|---|---|
| European size, issuer, income treatment | Deutsche Börse's monthly ETF statistics workbook, matched by Xetra ticker, then by name. Funds not on Xetra have no size | every 2 days |
| Listed options (US) | Cboe's symbol directory | daily |
| Net flows over 3 and 12 months (US) | SEC's quarterly N-PORT data sets, two small tables read by range request out of 450 MB. The figures are three to seven months old | weekly |
| 3- and 5-year returns, dividend growth, missing European yields | Yahoo's weekly closes and payments, one request per fund: 2,500 funds an hour, busiest first, each fund weekly | hourly (`fund-history-us`, `fund-history-europe`) |

Checked and left out: Yahoo's European fund sizes (their currency is unstated and varies) and SIX's units in issue (only the Swiss-registered part).

### Universe, ratings, flows and options

The payload types mirror `apps/stockwatcher/lib/universe.ts` and `lib/alt/market/finviz-types.ts`; there is no workspace link, so change both sides together.

| Dataset | Parameters | Sources |
| --- | --- | --- |
| `universe.europe` | none | The same screener over 15 European exchanges, market cap at least $300M in USD. Yahoo also lists foreign shares there: a listing trading under 0.005% of its company's value a day is dropped, and each company is kept once, at its busiest listing (`universe/europe.ts`) |
| `universe.funds` | none | ETFs on Xetra, London, Milan, SIX, Paris and Amsterdam trading $50K a day or more, one row per fund with its other listings, size and issuer |
| `universe.funds.us` | none | The same for ETFs on US exchanges, with fund size in USD, category, listed options and flows |
| `universe.stocks` | none | Yahoo screener (US-listed on NASDAQ, NYSE and NYSE American, market cap at least $300M), queried again per sector and industry for classification; Yahoo spark daily closes for trailing returns |
| `ratings.issuer` | `symbol` | Agency grades as the issuer states them in its FWP pricing term sheets and latest 10-K/10-Q, senior unsecured long-term only; synthetic rating from Yahoo statements and Damodaran's January 2026 coverage tables |
| `etf.flows` | `symbol` | Daily: the iShares fund data download and State Street NAV history. Monthly: SEC N-PORT part B (whole series, so Vanguard ETFs include their mutual fund share classes) |
| `options.iv` | `symbol`, `days` (default 365) | The relay's own 30-day ATM archive, then AlphaQuery, then the Cboe volatility indices |
| `options.history` | `symbol`, `days` (default 365) | IV by horizon and skew through time: the archived chains, or AlphaQuery's horizons while those cover more days. Never spliced |
| `options.board` | none | One row per archived name: IV, its 1, 5 and 21 session change, percentile, realised, slope, skew, estimated dealer gamma. 503 until a session is archived |
| `options.contracts` | `symbol`, `before` (date) | The whole chain archived on the last session before a date, for open-interest changes. 404 when there is none |
| `sec.facts` | `symbols`, `tags` (comma lists, at most 600 and 120), `since` (year) | SEC companyfacts compacted per tag, many companies a call; ones still being read are listed as pending |
| `fundamentals.metrics` | none | Trailing-twelve-month growth, margins, returns and leverage for every company read so far |
| `options.flow` | `limit`, `minPremium`, `side=all\|call\|put` | Yahoo option chains of the names in `alt/options/liquid.ts`. Premium is volume times last price; Yahoo gives no trade direction |
| `options.tape` | `symbol`, `contract` (OCC), `date`, `minPremium`, `minDays`, `maxDays`, `side`, `aggressor=all\|buy\|sell`, `kind=all\|sweep\|block\|single\|multi`, `sort=time\|premium`, `limit` | Every OPRA trade of a symbol or contract in a session with the bid and ask it met, from ThetaData. 503 without `THETADATA_URL` |
| `options.tape.market` | the same filters | The liquid list's trades together: net premium by symbol and the largest orders |

**Trades of one contract** come from the owner's IBKR login when `IBKR_GATEWAY` is set and ThetaData is not (`python/ibkr.py`, read by `alt/options/tape/ibkr.ts`).

- `docker-compose.markets.yml` runs the gateway under the `ibkr` profile: set `COMPOSE_PROFILES=ibkr`, `IBKR_GATEWAY=ib-gateway:4003`, `IBKR_USERNAME`, `IBKR_PASSWORD` and `IBKR_TOTP_SECRET` (the base32 authenticator secret) in `.env.markets`. The login needs the OPRA Top of Book subscription and the Market Data API acknowledgement. `infra/compose/ib-gateway/supervise.sh` enters the codes. When the login is open in TWS, the app or the Client Portal the gateway steps aside and tries again after 10 minutes, then 20, up to an hour. After three refused codes it stops until the container is restarted.
- The credentials are kept in the platform vault: `dz vault secret list platform-kv -g platform`, `markets-relay-ibkr-{username,password,totp-secret}`. Nothing copies them to Forge: `.env.markets` is still written by hand.
- The API is read-only. IBKR serves one market data session per username, so TWS or the phone app can take the quotes away; the dataset then says so in `notice`.
- IBKR streams no option trades. A contract being read is polled every 20 seconds for new ones, its quotes are streamed for the side, and earlier trades are loaded from the latest back, judged by five-second average quotes (`averaged`). The 20 largest of those are then judged again by exact quotes, after which the tape starts a new `run`. Requests share a budget of 55 in ten minutes, of which the past may take 25. Five contracts at once.
- Conditions are OPRA's message types, mapped in `ibkr.ts`: `f`–`u` are multi-leg, `S` `b` `d` sweeps, `B` `D` `F` `H` late reports. Trades are stamped to the second, so fills are not joined. `bands` splits a contract's premium by where it met the spread.

**Live quotes, books and bonds** (`ibkr.quotes`, `ibkr.listing`, `ibkr.book`, `ibkr.bonds`; `python/ibkr_market.py`) use the same login: Stockwatcher gives `ibkr.*` to every signed-in account, not to its anonymous preview. All readers share one login's 90 lines.

- A line opens when an instrument is first read and closes 45 seconds after the last read; at most 90 of IBKR's 100. A closed line's prices are remembered for six hours.
- US shares are refused through the API (error 10089), as are the European home exchanges. European shares are quoted from Cboe, Aquis and Tradegate instead, Korea and Abu Dhabi from their own exchange. Euronext's retail derivatives cannot be searched by underlying.
- Government curves take one bond per tenor out of the three nearest, chosen in the background (`loading`) and kept for an hour. IBKR does not mark inflation-linked bonds; they are told by a yield well below their neighbours'. Yields are worked out from the clean price.

**Trades of everything** (`alt/options/tape`) come from [ThetaData](https://www.thetadata.net) through its Java terminal, which `docker-compose.markets.yml` runs beside the relay under the `trades` profile. They need Options Standard or Pro.

- To turn them on, set `COMPOSE_PROFILES=trades`, `THETADATA_API_KEY` and `THETADATA_URL=http://127.0.0.1:25503` in `.env.markets`, then deploy the relay. Only one terminal may run per account, so do not run another on the same key.
- The retail plan is licensed to one person. The relay does not know who is reading, so a caller must check: Stockwatcher serves `options.tape*` to every signed-in account by the owner's choice.
- A trade at or above the ask counts as bought, at or below the bid as sold, and between them as neither. Trades reported late have no side. Spreads and stock-tied orders are totalled apart and left out of net premium.
- Fills of one sweep are joined when they share contract, side and condition and are at most 300 ms apart. OPRA does not identify orders, so this is an inference.
- Tapes live in memory. A restart reloads the session, and past sessions are read from ThetaData when asked for. Older orders under `listedFrom` are counted in the totals but not listed, and a later cancel of one is ignored.

`universe.*` and `options.flow` are built in the background: a request never waits for a build, and answers 503 until the first one finishes (a few minutes). A build that comes back partial is discarded and the previous copy stays.

| Warmer | Every | Does |
| --- | --- | --- |
| `data:universe` | 10 min | Quotes in US hours and once after the close, classification weekly, trailing returns once per session |
| `data:options-flow` | 20 min | Scans the liquid list in US hours, once more after the close |
| `data:options-tape` | 1 min | Brings the liquid list's trades up to date, one request slot short of the plan's limit. Off without `THETADATA_URL` |
| `data:options-iv` | 30 min | After the close, archives each whole chain (`option_days`: a summary for good, the contracts for 400 days) for the liquid list and any symbol requested in the last 30 days |
| `data:options-seed` | 30 min | Fetches AlphaQuery's 30-day history for liquid names that have none, 25 a run |
| `data:sec-fundamentals` | 30 min | Reads companyfacts for US filers into `sec_facts` and their ratios into `sec_companies` |

Warmers run only with the archive database. Without it the two snapshots are built when first requested, `options.iv` records a symbol's point when it is asked for, and nothing survives a restart. US holidays are not modelled.

iShares and State Street publish full share histories, so daily flows need no accumulation; other issuers have monthly flows only. A share split is taken out of the daily flow when the share count and the NAV move by inverse ratios on the same day.

Two endpoints read the store without fetching. `GET /v1/data/document?source=&key=` returns one stored document. `GET /v1/data/versions?source=&key=&limit=` returns that document's archived payloads, newest first.

Code is in `src/data`:

- **`store.ts`**: `data_documents` holds the current copy of every document. `data_versions` keeps each distinct payload a refreshing document has had, which is the historical archive for sources that publish only a current view.
- **What gets versioned**: payloads over 1 MB and documents with ttl 0 keep only their current copy, and so does any `cached({ versions: false })` call (raw Yahoo bars, the raw IBKR file). Those keep their history in purpose-built documents instead.
- **Storage location**: both tables live in the archive database (`MARKETS_ARCHIVE_DATABASE_URL`). Without it, documents live in memory and nothing is archived.
- **`alt/cache.ts` `cached()`**: a read-through over the store. A failed refresh serves the last good copy marked stale, and a transient failure cools the source for two minutes. `alt/passthrough.ts` `readThrough` does the same for Yahoo and SEC but without the cooldown. Immutable documents (a 13F by accession) are kept forever.
- **`alt/registry.ts`**: the handlers, plus the warmers that run as `data:<name>` archive collectors. They are in `MARKETS_ARCHIVE_COLLECTORS`'s default set, or you can name `data` explicitly.
- **`local.ts`**: gives the data code in-process access to the Python worker's routes and to the archive reads.

Domain notes:

- **Names to tickers**: government records name companies, not tickers. `alt/entities.ts` resolves names against SEC's ticker file. It accepts a shortened prefix only when every dropped word is a division word, and has curated overrides for brands and subsidiaries. Fix a wrong match there.
- **Borrow history**: IBKR publishes only its current stock-loan file, and iBorrowDesk refuses automated clients. So `data:ibkr-borrow` appends every snapshot to first-letter documents (`ibkr-borrow-history`). It keeps every fee change, or 5% move in lendable shares, for two weeks, then one closing point per day, for 120 days.
- **Licences**: ApeWisdom/Reddit, Google Play and ADS-B are non-commercial sources. They are exposed by the owner's choice and read from the archive tables above. StockTwits' terms limit automated reading to its approved API, which takes no new registrations, and Finviz's terms do not license its calendar. Each has its own datasets, so it can be switched off alone.
- **Blocked sources**: LDA and Senate eFD answered 403 (Akamai) to every client tried on 2026-11-28, and patents need `USPTO_API_KEY`. Stockwatcher keeps those functions unwired.
- **Growth**: `sec.text` stores filing text up to 15M characters per path, and nothing prunes old documents yet.

Publisher keys and identity are read here, not in Stockwatcher:

| Variable | Use |
| --- | --- |
| `SEC_USER_AGENT` | Contact string SEC requires on every request |
| `FRED_API_KEY` | Optional; without it FRED is read through its CSV endpoint |
| `IBKR_GATEWAY` | `host:port` of an IB Gateway, for the trades of single option contracts |
| `IBKR_CLIENT_ID` | API client id, default 71 |
| `THETADATA_URL` | The ThetaData terminal; without it `options.tape*` answer 503 |
| `THETADATA_CONCURRENCY` | Requests the plan allows at once, default 4 (Standard); 8 on Pro |
| `FEC_API_KEY` | FEC PAC data; `DEMO_KEY` allows about ten calls an hour |
| `FINNHUB_API_KEY` | Finnhub company news; without it that source answers a permanent 503 |
| `OPENFIGI_API_KEY`, `LDA_API_KEY`, `USPTO_API_KEY` | Optional |

To carry over what Stockwatcher's old cache accumulated (borrow history, App Store snapshots, immutable filings), run this once before Stockwatcher switches over:

```sh
STOCKWATCHER_DATABASE_URL=… MARKETS_ARCHIVE_DATABASE_URL=… bun scripts/import-stockwatcher-cache.ts [--execute]
```

It is a dry run without `--execute`, and it keeps any document the relay already holds with a newer fetch.

## WebSocket

Connect to `/ws?token=<short-lived-token>`. The existing web endpoint `POST /api/admin/markets/realtime/token` issues tokens for admin sessions. A trusted service holding the signing secret can also use `mintRelayToken` from `@repo/markets/core`. Configure `MARKETS_RELAY_ALLOWED_ORIGINS` with the browser origins that will connect.

Send `{"type":"subscribe","tickers":["AAPL","BTC-USD"]}` or `{"type":"unsubscribe","tickers":["AAPL"]}`. The relay sends `ready` messages with connection status and batched `quotes` with provider timestamps. Send `{"type":"ping"}` periodically and expect a `pong`. The relay shares one upstream subscription across clients and disconnects from Yahoo when nobody is subscribed.

Yahoo Finance describes its API as intended for personal use. Check the relevant terms and exchange data rights before distributing data to other users. [yfinance project documentation](https://github.com/ranaroussi/yfinance#readme)

### Macro and AI compute

No dataset here needs a key of its own; FRED uses `FRED_API_KEY` where it is set.

| Dataset | Serves | Built from |
|---|---|---|
| `macro.board` | 30 US series with recessions and economists' forecasts | FRED and the New York Fed; the Finviz calendar for ISM and every forecast |
| `macro.surprises` | A growth and an inflation surprise index, and each release's miss | The Finviz calendar |
| `fed.path` | The rate priced after each FOMC meeting, its odds, and how both moved | 30-day fed funds futures, checked against Kalshi |
| `gdp.nowcast` | Every GDPNow forecast since 2014, its parts, the release that moved it, and the first official figure | Atlanta Fed |
| `market.margin` | Margin debt, free credit and the S&P 500 | FINRA |
| `market.revisions` | Raised and cut earnings estimates for the 100 largest US companies | Yahoo Finance |
| `market.groups?by=` | `sector`, `industry`, `country` or `capitalization`, every Finviz view in one table | Finviz groups |
| `ai.gpu` | GPU rent per hour by model | United Compute GPU Price Index (CC BY 4.0) |
| `ai.tokens` | Weekly tokens by model and lab | OpenRouter rankings |
| `ai.buildout` | Capital spending, data centre construction, TSMC revenue | SEC filings, Census Bureau, FinMind |

- **The calendar backfills itself.** `finviz.economic` weeks go back to January 2021,
  40 weeks every 15 minutes, so a new relay takes about two hours to have every
  forecast and the whole surprise index. Series without a forecast yet still show.
- **ISM is not on FRED**, and free mirrors of it are stale. The calendar is the only
  source, so its history starts in 2021.
- **A surprise is scored only against that release's earlier misses.** Scoring with the
  whole history would leak later data into past points. The largest tenth is left out
  because 2020 and typing errors would swamp the rest.
- **A futures month averages the days before and after a decision.** A month without a
  meeting gives the rate directly; otherwise it is solved from the month's average.
- `ai.gpu` and `market.revisions` keep their own history: neither publisher serves one
  for long.
