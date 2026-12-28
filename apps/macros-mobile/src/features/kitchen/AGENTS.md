# Kitchen

Stock rules (checkpoints, units, cooked servings) are the server's:
`apps/macros/lib/pantry/AGENTS.md`.

## Pantry

- Pantry writes are online only and never queued: a delayed absolute count would
  erase whatever was eaten in between. Offline, disable the controls.
- `PUT /api/pantry` sets an absolute amount. With `unit`, `quantity` is in that
  unit and `basis` is the serving the unit was measured against. The sheet sends
  both; a row's stepper omits `basis` because its `servingsPerUnit` is already in
  the row's basis.
- Only the last stepper write in flight takes the server's answer.
- Pantry writes also invalidate recipes (their coverage) and food search.
- Show nothing pantry-related while the pantry is empty.

## Recipes

- Cook mode is on the root stack, not the Kitchen's, so the recipe-log sheet can
  present over it.
- The List's reorder mode replaces the whole root because SwiftUI's edit list
  cannot nest in a scroll view.
- Recipes are also written on the web, so the app must round-trip everything
  `/kitchen` can write. Text is edited as markdown-lite through
  `@repo/macros-core/recipe-content`; blocks convert in `article-draft.ts`.
- A save sends ingredients only when `draftFingerprint` changed, since sending
  them writes a new nutrition snapshot.
- Publishing lists a recipe in the public `/recipes` browse. Never describe it as
  link-only sharing.
- Photos are JPEGs up to 3 MB, reserved through `POST /api/recipes/images`.
  Persist storage keys, not signed URLs, and block Save while one uploads.
- Recipe editor changes need a pass on a device; typecheck and bundles prove
  nothing about interaction.
