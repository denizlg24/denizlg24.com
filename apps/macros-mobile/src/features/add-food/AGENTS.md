# Adding and logging food

The model is the owner's web app's: a row's "+" stages food on the plate, and
everything on the plate is logged together. Keep it; do not introduce meals.

- Timers stall in the hub until the next native event, sometimes longer; the
  cause is unknown. Keep delayed timers off any path that has to finish by
  itself. Do not add a debounce to search without finding the cause: the first
  query is sent and later ones are not, so a quick manual check looks fine. The
  API's request log is the evidence.
- Search therefore sends every keystroke and React Query aborts the superseded
  one. It is never retried and never persisted.
- Logging is optimistic through the ledger in `api/pending-logs.ts`. Never write
  the optimistic sum into the query cache: any refetch landing mid-write would
  flash the old figures back. Totals add the ledger in `select`, counting an entry
  only against data fetched before its write was confirmed. So fetchers of totals
  stamp what they return, structural sharing is off for those keys, and a cached
  object rebuilt from another goes through `carryFetchStamp`.
- Writes run serially in the log scope and only the last one queued refetches. A
  refused plate item goes back on the plate and leaves the ledger.
- `PlateHeaderButton` is our own view because the native toolbar badge sometimes
  came back empty. The search field stays under the bar: in the bottom toolbar,
  focusing it hid Log.
- A food amount uses `AmountBar`'s keypad. Other numbers use the native decimal
  pad with `parseDecimal`, which accepts a comma.
- A sheet opened from outside the hub lands in the hub afterwards (`goToHub`);
  logging closes both (`leaveAfterLogging`).
- `for=pantry` travels from `/scan` through `/label` and `/create-food`, which
  then open the pantry sheet instead of the log. A new step must pass it on.
- `/recipe-log/[id]` on the root stack is the only way to log a recipe.
