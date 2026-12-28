# Pantry

- `pantry_items` is a checkpoint, not a running total: the balance is the
  stock at the checkpoint minus logs created after it, so backdated, copied and
  saved-meal entries count, and edits and deletions correct themselves. Setting
  stock means "on hand now" and starts a new checkpoint.
- Stock is in servings of the stored food's basis; `unitLabel` and
  `servingsPerUnit` only name how it is counted. Convert through grams where
  both sides have a weight (`@repo/macros-core/pantry`), never serving for
  serving across units.
- The public balance floors at zero but overconsumption is kept, so deleting an
  excessive log restores the right amount.
- A recipe log draws on its snapshot's ingredients
  (`recipe_snapshot_ingredients`), so editing the recipe never changes what an
  earlier log consumed. Quick adds consume nothing.
- A row holds either a food or cooked servings of a recipe (`recipeId`); a
  check enforces one. Storing a batch uses up its ingredients.
- A recipe logged while it has stored servings is stamped `fromPantry` at write
  time (`eatsFromStoredRecipe`) and draws only on those servings. Every path
  that creates log entries must call it. The flag is never recomputed, so later
  pantry edits do not re-route old logs.
- Food search (`lib/foods/search.ts`, `search.ts` here) shows stocked foods,
  history and the owner's foods first, capped by `LOCAL_RESULT_LIMIT` and
  counted outside `limit`, so nothing local can push a catalogue match off the
  list. The catalogue keeps its own order; brands are not demoted.

Database tests need an isolated, migrated local database:
`MACROS_PANTRY_TEST_DATABASE_URL=<local-url> bun test lib/pantry`.
