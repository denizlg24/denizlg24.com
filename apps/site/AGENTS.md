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
- **`/admin`, `/auth` and OAuth callbacks redirect** instead: their session
  and state cookies are host-only on the admin.
- **Forms go through `lib/forward.ts`,** which names the visitor's address with
  the shared secret; through the plain rewrite every visitor would share one
  rate limit.
- `ADMIN_ORIGIN` is compiled into the redirects and rewrites at build time.

## Design

Plain CSS in `app/globals.css`, no Tailwind and no `@repo/ui`: this site has
its own look. Instrument Sans on a cool paper, hairlines, no boxes. The five
keyword colours (`components/key.tsx`) are the die's interference colours
darkened to 4.5:1; use them on words, a few per page, never on surfaces.

## Rollout (once)

1. Deploy web with this change; it adds `/api/public/site`.
2. `admin.denizlg24.com`: add the domain to the `denizlg24` site, register
   `https://admin.denizlg24.com/auth/callback` on the web OAuth client, then
   set `WEB_PUBLIC_URL=https://admin.denizlg24.com` on web. Every browser signs
   in once more. Add the same host to the Google, Instagram and connector
   redirect lists when convenient; the old ones redirect.
3. Create the `site` site on Forge without domains, set `REVALIDATE_SECRET`
   to web's value, and deploy it. Check it on its generated host.
4. Move `denizlg24.com` (and `www`) from the `denizlg24` site to `site`, and set
   `SITE_REVALIDATE_URL=https://denizlg24.com/refresh` on web. Moving the
   domain back is the rollback.
5. Merge the change that removes the old public pages from web.
