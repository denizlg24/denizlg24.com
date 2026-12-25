# Public site

`denizlg24.com`: the portfolio, blog and forms. `apps/web` is the admin, its API and
the content, at `admin.denizlg24.com`. Forge site `site` in the `denizlg24`
group, port 3011 (`just site`).

- **No database and no storage credential here.** Everything rendered comes from the
  admin's `GET /api/public/site` (`siteContentSchema`, `@repo/schemas/site`),
  which returns published content only. A new field goes into that schema
  first. `SITE_CONTENT=sample` renders `lib/sample-content.ts` instead: CI
  builds with it, since no admin runs there.
- **Pages are static, cached a day under one tag.** The admin posts to
  `/refresh` (`SITE_REVALIDATE_URL` on web, `REVALIDATE_SECRET` on both) after
  publishing. An unreachable admin throws, so Next keeps the last good page
  and a build fails rather than shipping an empty site.
- **`/api/*` on this host still belongs to the admin.** Desktop, the phone
  apps, the extension, Tally, picron jobs and bank redirects were built
  against `denizlg24.com/api`, so `next.config.ts` rewrites it. Bodies pass up
  to 260 MB (`proxyClientMaxBodySize`; Next truncates silently past it) and a
  quiet response survives 30 minutes. New clients should use
  `https://admin.denizlg24.com`. The token audience stays
  `https://denizlg24.com` on both hosts.
- **`/admin`, `/auth` and browser callbacks redirect** (307, query kept)
  instead: their session and state cookies are host-only on the admin. The
  callback URLs registered with Google, Meta, Vercel, Enable Banking and MCP
  servers stay on `denizlg24.com`, and web keeps sending those as
  `redirect_uri`; nothing has to be re-registered. A new callback route in web
  goes into `browserCallbacks` in `next.config.ts`; a test compares the two.
- **Forms go through `lib/forward.ts`,** which names the visitor's address with
  the shared secret; through the plain rewrite every visitor would share one
  rate limit.
- `ADMIN_ORIGIN` is compiled into the redirects and rewrites at build time.

## Design

Plain CSS in `app/globals.css`, no Tailwind and no `@repo/ui`: this site has
its own look. Instrument Sans on a cool paper, hairlines, no boxes. The five
keyword colours (`components/key.tsx`) are the die's interference colours
darkened to 4.5:1; use them on words, a few per page, never on surfaces.

## The die

The home page is a photograph of a chip whose blocks are this monorepo's apps
and packages. `lib/die/` holds it; nothing is a 3D library.

- `floorplan.json` is the data: lines and workspace dependencies per block.
  `bun run die:floorplan` recounts it, then `bun run die:render` redraws the
  posters and `opengraph-image.jpg` (needs Chrome). Commit both together: the
  poster is the first paint and the canvas replaces it, so they must match.
- The live chip grows from that base: `die.yml` counts every push to `main` and
  publishes the result on the `die` prerelease; `live.ts` reads it hourly and
  falls back to the committed file. `growDie` keeps the committed cuts and
  scales the blocks inside them, so the poster still lines up. A new app
  appears beside the smallest blocks until the floorplan is recounted.
- `layout.ts` (treemap), `camera.ts` (poses, picking, projection) and
  `stops.ts` (which project lights which blocks) are pure. `camera.ts` and the
  shader in `renderer.ts` trace the same ray; change both or labels drift.
- `texture.ts` draws the layers in a worker. Its channels are oxide thickness,
  metal and grating direction, not colour: the shader turns them into
  interference and diffraction. `FINISH` pins the large blocks' colours.
  Names are a second texture, so the oxide never colours them: `labels.ts`
  fits each to its block, the shader leaves out those too small to read, and
  traces run under the plates.
- `engine.ts` draws only while something moves: one sample per pixel in motion
  (and fewer pixels if frames run late), four once settled.
- Without WebGL2, the poster and all text stay. Under reduced motion the camera
  cuts between stops, and there is no glint or pulse.
- A project joins the die through `PROJECT_BLOCKS` in `stops.ts`.
- The next-word sampler, the attention arcs and the waveform compute from the
  projects' tags and the GitHub calendar. Keep them real; no invented figures.

## Rollout (once)

1. Deploy web with this change; it adds `/api/public/site`.
   Do steps 2 to 4 in one sitting and use only `admin.` in between: until the
   domain moves, a sign-in started on `denizlg24.com` ends on the other host.
2. `admin.denizlg24.com`: add the domain to the `denizlg24` site, register
   `https://admin.denizlg24.com/auth/callback` on the web OAuth client, then
   set `WEB_PUBLIC_URL=https://admin.denizlg24.com` on web. Every browser signs
   in once more. Leave `GOOGLE_CALENDAR_REDIRECT_URI`, `INSTAGRAM_REDIRECT_URI`
   and `VERCEL_APP_REDIRECT_URI` alone.
3. Create the `site` site on Forge without domains, set `REVALIDATE_SECRET`
   to web's value, and deploy it. Check it on its generated host.
4. Move `denizlg24.com` (and `www`) from the `denizlg24` site to `site`, and set
   `SITE_REVALIDATE_URL=https://denizlg24.com/refresh` on web. Moving the
   domain back is the rollback.
5. Merge the change that removes the old public pages from web.
