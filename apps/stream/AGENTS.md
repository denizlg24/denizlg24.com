# Stream (apps/stream)

Family film and series catalogue at `stream.denizlg24.com`: web UI (also the
TV client), `/api/v1/*` for `apps/stream-mobile` and `apps/stream-desktop`,
and the ingest jobs. Design and rollout: `docs/internal/plans/031-stream.md`.
Family-facing, so the storage copy rules apply: plain language, friendly
empty states. Owner-only detail lives on `/profiles` behind `role = owner`.

- **Playback contracts distinguish files, embeds and trailers.** `lib/playback.ts`
  selects the title/episode and returns VidSrc's documented IMDb embed URL in
  `Playback.embed`; it never treats an HTML page as a direct `PlaybackSource`.
  Web/desktop use an iframe; mobile uses a WebView. Never add resolvers
  or scrapers. Clients use the underlying `vsembed.ru` embed directly to
  avoid the outer ad scripts and receive VidAPI `PLAYER_EVENT` messages. Verify
  message origin, frame source and media identity before saving timestamps via
  `/progress`. Restore saved time with the player seek command. `/viewing` saves
  selections and manual completion; never estimate time from sound or a timer.
  Completion opens a cancellable next-episode countdown. Official YouTube
  trailers use `Playback.trailer` and never save viewing progress. Episode previews come from cached TMDB season details and
  fall back to IMDb metadata when TMDB is unavailable.
- **A tenant, not a first-party client.** deniz auth gives first-party
  tokens to superusers only, so Stream is the owner's `family` tenant
  (`STREAM_TENANT_ID`). `isFamilyToken` is the admission test: the assigned deniz auth audience,
  or the owner and `STREAM_FAMILY_SUBJECTS` for installations without one. A tenant
  token alone never grants access to the shared household. Tokens never
  carry `superuser`, the owner's included. `STREAM_OWNER_SUBJECT` makes the
  owner's member row `owner`.
- **Two ways in to `/api/v1`.** A bearer (native clients), or the web
  session cookie on GET only. Every web write is a server action
  (`app/actions.ts`), so a cookie never authorises an API mutation.
- **Profiles belong to the household.** Every admitted member can select and edit
  every profile. `member_subject` records who created it; it is not an access
  boundary. First sign-in creates a profile only if the household has none.
  Creation/deletion take a transaction lock around the household-wide five-profile
  limit and the last-profile guard.
- **The audience is the sofa.** `stream-sofa` holds the profile ids
  watching. Recommendations are cached per audience (`recommendations.audience`
  = sorted ids), any kids profile makes the whole audience kid-safe, and
  saves and progress apply to everyone sitting down. If anyone on the sofa
  prefers `classic`, the room gets classic.
- **What a sofa may see is `AudienceRules`** (`lib/audience-rules.ts`), passed
  to every catalogue query in place of a kids flag. The stricter setting wins:
  any kids profile makes it kid-safe, and Indian-language cinema
  (`INDIAN_LANGUAGES`, off by default per profile) shows only when everyone
  has it on. The language comes from TMDB, so unenriched titles pass. A cache
  that holds filtered titles is keyed by `rulesKey`, and changing a profile
  field that affects picks invalidates its recommendations in `updateProfile`.
- **Browse is a billboard over rows, built by `lib/engine`, not a model.**
  `GET /api/v1/browse?profiles=&tab=home|series|films|new` (`buildBrowse`,
  `lib/browse.ts`). `lib/engine/taste.ts` is pure and tested: a title is a
  bag of weighted features (genres, TMDB keywords, billed cast, directors,
  language, decade, kind); a profile's taste is that bag summed over its
  progress and list rows, signal-weighted and halved every 120 days;
  a candidate scores on overlap (a group's mean pulled toward its least
  pleased member), a Bayesian quality prior, reach, freshness, and a boost
  when TMDB recommends it for something the sofa liked. Rows are diversified
  with MMR and a title appears in two rows at most. A page is cached in
  memory per audience and tab until anyone on the sofa watches or saves
  something (`stateStamp`) or 15 minutes pass. `GET /titles/:id/similar`
  ranks TMDB's recommendations and feature overlap the same way.
- **Search is trigram over folded columns.** `stream_fold` (SQL) and
  `lib/fold.ts` (its JS twin, tested for parity) lower-case, strip accents
  and punctuation; `search_title`, `search_people` and `search_keywords` are
  stored generated columns with trigram indexes (`array_to_string` is only
  STABLE, hence `stream_fold_list`). `GET /api/v1/search` lowers
  `pg_trgm.word_similarity_threshold` for its own transaction so typos
  match; `/titles?q=` uses the same match and relevance at the default
  threshold. People, genres and themes in the answer come from the matched
  rows and an alias table, never a second index.
- **`ENRICH_VERSION` re-enriches the whole catalogue.** Raising it makes the
  enrich job revisit every row below it, unenriched first, then by
  popularity; a stored `tmdb_id` skips `/find`. Version 2 added logos,
  release dates, keywords, directors, `people`, TMDB's recommendations
  (`related`, TMDB ids of the same kind) and TMDB popularity — until it has
  run over a title, that title has no themes, logo or "More like this" of
  its own. The enrich job also refreshes `trending` (TMDB's day lists, every
  6 h) and imports trending titles IMDb's vote floor has not let in yet,
  by their IMDb id, so this week's releases exist.
- **Installed Android apps update from GitHub.** `GET /api/public/app/android`
  answers the newest `stream-android-v*` release with an APK (cached 15
  min; `GITHUB_TOKEN` optional); the app downloads it and hands it to the
  system installer.
- **The LLM now only explains and answers Ask.** Old clients' `/tonight` and
  `/home` still use `recommendationsFor`, whose pool is the engine's top
  120. **Recommendations go through web's `llm-service`**
  (`POST /api/admin/stream/recommendations`, `client_credentials` with
  `STREAM_WEB_OAUTH_CLIENT_ID/SECRET`). The candidate pool is built here, and
  a pick outside it is dropped. Language interest comes from positive viewing/saves (English at cold start);
  group ranking rewards shared tastes. Double bills match language and genre
  similarity, then audience rank. Any failure falls back to genre affinity, so
  the programme never empties.
- **The assistant (`/ask`, `GET /api/v1/assistant?q=`) is two model calls.**
  Web's `/api/admin/stream/assistant` turns the prompt into catalogue filters
  (`assistantIntentSchema`). `lib/assistant.ts` builds a kid-safe pool from
  them, relaxing the soft filters when fewer than 30 match, plus titles near
  any "like X". The recommendations route then ranks within that pool with
  the prompt. Without the model, the prompt's words become keywords and the
  pool's own order is served (`personal: false`).
- **Taste space is fixed per title.** `lib/taste-space.ts` places every
  title from its genres and votes, deterministically, and ingest writes
  `map_x`/`map_y`/`mood`. Moving an anchor moves the whole map, so the next
  ingest rewrites every row.
- **Ingest upserts, never deletes.** A title under `STREAM_MIN_VOTES` keeps
  its rows. `POST /api/jobs/ingest` and `/api/jobs/enrich` (bearer
  `STREAM_CRON_SECRET`) answer 202 and log to `ingest_runs` when they finish.
  Picron on pi-cloud schedules them: ingest daily at 04:30, enrich hourly at
  :15 with `limit=3000`. Most catalogue screens hide titles without a poster,
  so an enrich backlog reads as missing films. Run them locally with
  `bun run ingest` / `bun run enrich`.
- **Forge never migrates, and `.env.stream` is not production.** Its
  `STREAM_DATABASE_URL` is a local Docker Postgres, so `bun run db:migrate`
  migrates that copy only. Production is `proj_stream` on pi-cloud, bound to
  the Forge target as a resource (`forge_resource_credentials_reveal`). Before
  merging a schema change, run `STREAM_DATABASE_URL=<that url> bunx
  drizzle-kit migrate` from `apps/stream`. A deploy whose code expects a column
  the database lacks still passes `/healthz`, which reads no tables, and then
  fails every page. `0000_init` creates `pg_trgm`.
- **TMDB images are hot-linked** at TMDB's own sizes (`tmdbImage`), not
  through `next/image`, which would proxy every poster through this host's
  memory. The attribution line in the Tonight footer is required by TMDB's
  terms.
- **Subtitles come from Wyzie Subs, not the embed.** `GET
  /api/v1/titles/:id/subtitles?episode=` searches by IMDb id with
  `STREAM_WYZIE_KEY` (free key from store.wyzie.io/redeem, 1 000 requests a
  day; searches and files are cached six hours) and answers tracks whose
  `url` is `/api/public/subtitles/<token>`: the Wyzie download, as WebVTT,
  with `Access-Control-Allow-Origin: *`, because the provider's player fetches
  it from its own origin. The token is the base64url Wyzie URL and only
  `https://sub.wyzie.io/c/*` decodes, so the route is no open proxy.
  `/api/public/subtitles/off` has no cues. Clients pass the choice as
  `sub_url` (`embedPlayerUrl`), which overrides the provider's own pick —
  its menu is in the control bar the web and TV players clip. Without the key
  `configured` is false and only Off and Automatic are offered. The web
  player remembers the choice in the `stream-subtitles` cookie so the server
  renders the same frame.
- **Sports is two schedules merged** (`lib/sports`, `/sports`,
  `/sports/[id]`). The public one is fixturedownload.com's season feeds plus
  Jolpica for Formula 1, both free for personal use with the credit at the
  foot of the page; feeds are named in `catalog.ts` and held in memory for an
  hour. The provider's (`scheduleSchema` in `@repo/schemas/stream/sports`)
  adds streams, badges and live state. `match.ts` pairs them on sport, both
  team names and a start within three hours; spelling differences are aliases
  in `names.ts`. A provider match no fixture claims is still listed, which is
  how tennis, boxing and darts appear. `source.ts`
  `getAvailableStreams` is the only place that knows how the provider is
  reached, and returns an empty schedule until it is written; `provider.ts`
  caches it for 30 s, keeps the last good answer for 10 min and drops matches
  that don't fit the schema one by one. `real_url` reaches only the event
  page and `/api/v1/sports/:id`, never the list. `STREAM_SPORTS_SAMPLE=1` under `next dev`
  fakes a provider from the real fixtures.
- **Channels** (NFL Network, Sky Sports…) come in the same schedule.
  `channels.ts` `isChannel` tells them apart: no teams, and a station's name
  or a "24/7" section. They ignore the clock, are never paired with fixtures,
  and their id is made from the name so a link outlives the provider's id.
- **Every client reads one listing.** `sportsListing` and `sportsWatch`
  (`lib/sports/index.ts`) feed the website's pages and `/api/v1/sports` for
  the phone and TV; grouping and the waiting messages are shared functions in
  `@repo/schemas/stream/sports`.
- **`LivePlayer` (`@repo/stream-player`) plays broadcasts.** No seek bar or
  speed, a stream menu, "Go live" when behind, and the next stream on failure.
  HLS goes through hls.js, loaded on demand, except in Safari, where AirPlay
  needs the native player.
- **TV:** `components/spatial-nav.tsx` moves focus between `[data-nav]` with
  the arrows. An element claims arrows with `data-nav-own` (dials, the map,
  the player). TV mode comes from the user agent or the `stream-tv` cookie
  (toggle on `/profiles`).

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
