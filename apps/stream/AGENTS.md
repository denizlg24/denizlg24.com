# Stream

Family film and series catalogue at `stream.denizlg24.com`: the website, which is
also a TV client, `/api/v1/*` for `apps/stream-mobile` and
`apps/stream-desktop`, and the ingest jobs. Family-facing: plain language,
guidance and friendly empty states. Owner-only detail lives on `/profiles` behind
`role = owner`. Environment variables are in `DEPLOYMENT.md`.

| Area | File |
|---|---|
| Sports schedule, channels, live playback | `lib/sports/AGENTS.md` |
| Phone and Google TV app | `apps/stream-mobile/AGENTS.md` |
| The Chromium relay behind Sports | `apps/stream-relay/README.md` |

## Access

- Stream is the owner's `family` tenant of deniz auth, not a first-party client;
  its tokens never carry `superuser`, the owner's included. A tenant token alone
  grants nothing: `isFamilyToken` (`lib/auth.ts`) is the admission test.
- `/api/v1` accepts a bearer, or the web session cookie on GET only. Every web
  write is a server action, so a cookie never authorises an API mutation. Keep it
  that way.
- Profiles belong to the household: every member may edit every profile, and
  `member_subject` only records who made one.
- `STREAM_DEV_SUBJECT` bypasses sign-in for local previews. Never set it in
  production.

## Audience

- The sofa cookie holds who is watching; recommendations, saves and progress
  apply to all of them. Any kids profile makes the audience kid-safe, and the
  stricter setting always wins.
- Pass `AudienceRules` (`lib/audience-rules.ts`) to every catalogue query, never a
  kids flag. Key any cache of filtered titles by `rulesKey`, and invalidate it in
  `updateProfile` when a new field affects picks.

## Playback

- `/playback` separates files, embeds and trailers. An embed is an HTML page,
  never a direct source. Do not add resolvers or scrapers for titles.
- Clients open the provider's inner embed (`packages/schemas/src/stream/embed.ts`)
  to avoid the outer page's ad scripts. Check message origin, frame source and
  media identity before saving a `PLAYER_EVENT` timestamp, and never estimate
  progress from sound or a timer. Trailers save no progress.
- Subtitles come from Wyzie Subs, not the embed. `/api/public/subtitles/<token>`
  is CORS-open because the provider's player fetches it, so it must only decode
  `https://sub.wyzie.io/c/*` or it becomes an open proxy.

## Catalogue

- Browse is built by `lib/engine` from features and history, not by a model. The
  model only explains and answers Ask, through web's `llm-service`; picks outside
  the pool built here are dropped, and any failure falls back to local ranking.
- `/tonight` and `/home` remain for older clients.
- `stream_fold` in SQL and `lib/fold.ts` must behave identically (a test holds
  them together). Search columns are stored generated columns, hence
  `stream_fold_list`: `array_to_string` is only STABLE.
- Raising `ENRICH_VERSION` (`lib/tmdb.ts`) re-enriches the whole catalogue.
  Moving an anchor in `lib/taste-space.ts` moves every title on the map at the
  next ingest.
- Ingest upserts and never deletes. Most screens hide titles without a poster, so
  an enrich backlog looks like missing films. PiCron calls `/api/jobs/ingest` and
  `/api/jobs/enrich` with `STREAM_CRON_SECRET`; both answer 202 and log to
  `ingest_runs`. Locally: `bun run ingest`, `bun run enrich`.
- TMDB images are hot-linked at TMDB's sizes. `next/image` would proxy every
  poster through this host's memory.
- TMDB's terms require an attribution line, and the UI has none today. Restore it
  when touching the footer or `/profiles`.

## Migrations and deploys

- Nothing migrates production, and `.env.stream` names a local database, so
  `bun run db:migrate` only touches that copy. Before merging a schema change run
  `STREAM_DATABASE_URL=<production url> bunx drizzle-kit migrate` here.
- `/healthz` reads no tables: a deploy whose code expects a missing column goes
  live and then fails every page.
- Terraform (`infra/`) deploys the site.

## TV mode in the browser

`components/spatial-nav.tsx` moves focus between `[data-nav]` elements with the
arrows. An element that needs the arrows itself claims them with `data-nav-own`.
The user agent or the `stream-tv` cookie turns TV mode on.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
