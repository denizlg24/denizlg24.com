# @repo/console

The cloud console's frame and controls, lifted out of `apps/cloud` (plan 041/042
stack) so the auth and status admin consoles share one language before the
cloud stack merges: sidebar shell with ⌘K and ⌘B, record titles and route
tabs, URL-backed filter bars with facets, sortable headers, inline edits,
section-nav settings frames and the typed confirm.

- No app imports: no session, no API client, no platform types. Apps pass
  their nav, brand, user and palette commands in.
- When the cloud stack lands, `apps/cloud/components/console` should move onto
  these instead of its own copies (`combobox`, `filter-bar`, `sort-header`,
  `use-url-state`, `inline-edit`, `typed-confirm`, settings frame).
- Tailwind only sees these classes if the app's `globals.css` has
  `@source "../../../packages/console/src/**/*.{ts,tsx}"`.
