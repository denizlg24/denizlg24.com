# @repo/console

The console frame and controls shared by the auth, status, forge and ai-gateway
apps.

- No app imports: no session, API client or platform types. Apps pass in their
  nav, brand, user and palette commands.
- `apps/cloud/components/console` still holds its own copies of several of these
  (`combobox`, `filter-bar`, `sort-header`, `use-url-state`, `inline-edit`,
  `typed-confirm`). A fix here is not a fix there until cloud moves over.
- Tailwind sees these classes only if the app's `globals.css` has
  `@source "../../../packages/console/src/**/*.{ts,tsx}"`.
