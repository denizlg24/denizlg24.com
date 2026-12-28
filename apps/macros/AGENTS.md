# Macros

Nutrition tracker backend for `apps/macros-mobile` (iPhone and Android), plus
the public site, public recipes, the web recipe editor (`/kitchen`) and the
account pages. There is no web tracking app. It is the monorepo's one
multi-user app, so product copy is fine and it owns its own database.
Configuration is in `.env.macros` at the repo root (`.env.example` lists the
names); run it with `just macros web`. That file points at the production
database.

| Area | File |
|---|---|
| Pantry stock, stored servings, food search order | `lib/pantry/AGENTS.md` |
| Contributed foods, reports, takedowns, `/api/admin/*`, suspension | `lib/moderation/AGENTS.md` |
| API versions and cache revisions | `API.md` |
| The native client | `apps/macros-mobile/AGENTS.md` |

## API compatibility

- `/api/*` is the v1 contract and is also served at `/api/v1/*` through the
  explicit rewrites in `lib/api/versioning.mjs`. Released apps use both, so
  keep both URLs and their behaviour. Breaking changes get new versioned routes
  and schemas; never redirect old clients to a newer contract.
- Wire types live in `packages/schemas/src/macros`. A new required field breaks
  installed apps.
- `/ios/source.json` proxies a frozen SideStore source for old installs, and
  `/android/Macros.apk` streams the newest `macros-android-v*` release. Keep both.
- The download page's iOS version comes from the public iTunes lookup, never
  App Store Connect, which also reports builds still in review.

## Data rules

- Food data comes from `apps/nutrition`; store local snapshots so history
  survives changes there. Never mutate a historical food or recipe nutrition
  snapshot. Changing a recipe's ingredients, serving count or serving label
  writes a new one, and a log points at the snapshot it was made with.
- Refuse recipe cycles before writing ingredients.
- The food log is time-based. `mealType` is a bucket derived from `eatenAt` in
  the user's timezone (`lib/foods/meal-bucket.ts`), recomputed on every write
  that sets `eatenAt`; no request schema accepts a meal. Copies keep the
  source's time of day, duplicates keep its instant.
- Weigh-in photos: metadata in Postgres, bytes in object storage.
- Recipe content is the JSON block model in `@repo/schemas/macros`, never HTML.
  The only `dangerouslySetInnerHTML` is the recipe page's escaped JSON-LD. A new
  block type needs the schema, `normalizeBlocks`, both renderers
  (`app/_recipes/recipe-blocks.tsx` and the phone's), the TipTap converter
  (`app/kitchen/_components/editor-doc.ts`) and the phone's `article-draft.ts`.
- An ingredient's `displayName` replaces the food's name and brand in
  `getPublicRecipe`, before anything renders. On update, omitting it keeps the
  saved name; `null` clears it.

## Public pages

- Recipe pages, their share images, `/recipes` and the sitemap are static.
  Anything that changes a published recipe's content or visibility must call
  `revalidatePublicRecipes` (`lib/recipes/revalidate.ts`) after the write
  commits, or the old page stays public for up to an hour.
- `/changelog` and `/api/changelog` are parsed at build from
  `apps/macros-mobile/CHANGELOG.md`.
- The site's look is scoped to `.site` (`app/_landing/site-shell.tsx`).
  `/kitchen` and `/register` sit outside it on purpose.
- Marketing pages stay static, so the header reads the session on the client.

## Accounts

- `/account` lists devices straight from the `session` table: Better Auth's
  `listSessions` refuses sessions older than a day and would hand tokens to the
  browser.
- Deletion is Better Auth's `/delete-user`, with a password required by a hook
  in `lib/auth.ts`. `deleteAccountData` (`lib/account/delete.ts`) first clears
  stored objects, then rows that reference the user's own data with `RESTRICT`.
  Postgres checks `RESTRICT` row by row during the cascade, so a new `RESTRICT`
  reference between user-owned rows breaks deletion unless it is cleared there.

## Migrations and deploys

- Edit the schema in `db/schema/`, run `bunx drizzle-kit generate`, review the
  SQL, and migrate a local database.
- `macros-migrations.yml` migrates production (`proj_macros`) on a push to
  `main` that touches `drizzle/`, while Terraform (`infra/`) releases the app
  from the same push. Either can land first, so keep migrations additive and
  drop columns a release later. An empty `proj_macros_db` sits beside the real
  database; check the name before migrating by hand.
- A fresh database needs `create extension if not exists pgcrypto`.
- A type error on a table usually means the schema changed without a
  `drizzle-kit generate`; do not cast around it.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
