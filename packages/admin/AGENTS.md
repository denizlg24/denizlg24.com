# packages/admin — admin UI shared by web and desktop

Every admin feature is a component here; the hosts only mount it. Web wraps it
in `AdminFeatureShell`, desktop builds the provider value with
`useDesktopAdmin()` and renders the feature's exported skeleton while settings
load.

Wire types are `@repo/schemas`. Change the schema first and let
`turbo typecheck` surface both hosts; never add local wire types.

## Routing

- **Paths come from `routes.*` on the context, never from props.** The
  interface and the `withQuery` / `withSegments` helpers are `src/routes.ts`;
  each host maps it once (`apps/web/lib/admin-routes.ts`,
  `apps/desktop/lib/admin-routes.ts`), so a host that forgets a route fails to
  typecheck.
- **Desktop is a static export.** It addresses a record with `?id=` where web
  uses a segment, wraps detail routes in `AdminRecordRoute` /
  `AdminQueryRoute` (`apps/desktop/components/admin-route.tsx`), and needs
  every route in `KNOWN_ROUTES` (`apps/desktop/context/user-context.tsx`) or
  it renders not-found.
- A new routed surface: an `AdminRoutes` entry, both host maps, a real
  directory in each app, and the desktop `KNOWN_ROUTES` entry.

## UI

- **Built from `@repo/ui`'s page system** — read `packages/ui/DESIGN.md`
  before adding a page, dialog or list. Editorial: small text, muted
  secondary info, `tabular-nums` for numbers, hairlines over bordered cards.
- **No sheets for content.** Use a wide dialog (body scrolls, max height) or
  a route; only confirms stay compact. Genuine overlays beside what they act
  on (the agent launcher, the papers reading sheet, markets order tickets)
  are the exception.
- **Loading is a content-shaped skeleton** exported next to the page
  (`ContactsSkeleton` in `contacts/contacts-page.tsx`).
- **React Compiler is on in both hosts, so render-time reads of mutable
  module state are memoized on their inputs.** `cache.get(ref)` in a hook body
  is cached on `ref` and never re-read when the cache fills, so the skeleton
  stays for good. Read external caches through
  `useSyncExternalStore` with the data itself as the snapshot (`useRecord`,
  `useSource`), or keep the state in a zustand store.

## Workspace

Pages, editor, themes, components and surfaces: `src/workspace/AGENTS.md`. The
server side is `apps/web/lib/workspace/AGENTS.md`, and the other domains are
listed in `apps/web/AGENTS.md`.
