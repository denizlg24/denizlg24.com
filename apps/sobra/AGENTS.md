# Sobra

Family budgets. Each person has their own accounts, budgets and payments; nobody,
the owner included, can read another person's. Family shows what each person has left,
unless they turn it off, and only the balances they choose to share. Web here, phones in `apps/sobra-mobile`, wire types in
`packages/schemas/src/sobra.ts`.

- **UI copy:** plain labels, nothing that explains, except in `/connect`. No gamification, no cards, no
  nav icons. The design is hairlines and type; tokens are in `app/globals.css`.
- **One API for every client.** `/api/v1/*` takes a phone's bearer token or the web's
  cookie. Cookie writes need the app's own `Origin`. Write handlers with `route()`
  from `lib/session.ts`, which hands over the member; every query filters by it.
- **Amounts** are integer minor units, negative when money leaves. `baseMinor` is the
  member's own currency, `null` until a rate is known: never add it up as zero
  without showing `unconverted`. Spending totals are positive.
- **`lib/money` is pure** and holds every rule about money. Tests live beside it.
- **`settle(subject)`** (`lib/refresh.ts`) reworks everything derived: rates,
  transfers, categories, recurring, alerts. Call it after anything that changes
  payments, budgets or rules. It can run at any time, any number of times.
- **A bank's payment id is a hint.** Banks reissue ids and rename pending payments
  when they book, so `planIngest` matches on content too. Never insert a payment
  any other way.
- **A payment gone from the bank becomes `void`**, and is never deleted: the bank may
  list it again.
- **Categories:** a shop's own answer first, then the decision model over the member's
  categories, then a small model that may add one. An unsure answer goes to
  "To check"; it is never guessed. People's names and account numbers are not shops
  and must not become categories.
- **Bills:** `reconcileRecurring` takes only what is steady. "Find bills" asks the
  small model about the rest (`lib/ledger/detect.ts`), and everything it says waits
  for the member's yes. Dates and amounts come from the payments, never the model.
- **The model says what a party is; the calendar only confirms it.** `detectedRule`
  looks for the dates most payments keep to and ignores charges beside them. A check
  that wants every payment to fit rejects real subscriptions.
- **Changing how `shopKey` reads a name moves saved keys** (`lib/ledger/rename.ts`), so
  it must give the same answer for its own result.
- **An amount that varies expects its average**, without a bonus month (`usualAmount`).
- **No `<select>`:** a choice from a list is `PickerField`, a dialog that searches and
  filters once the list is long.
- **Budget totals include spending with no budget**, so the headline cannot look better
  than the account does.
- **Banks:** at most three unattended syncs a day per connection, since many allow
  four. A sync someone asks for carries their IP and user agent and does not count.
- **Push** goes straight to APNs, FCM and Web Push. A category of alert is one key per
  situation: seeing it again updates it.
- **Practice sign-in** exists only under `next dev` with `SOBRA_PRACTICE_SIGN_IN=1`.
- `lib/worker.ts` runs in the server process, guarded by an advisory lock.
- A lock held while other work runs takes its connection from `locks`, never `db`.
  From one pool, enough members settling at once each hold a connection and wait
  for another, and the whole server stops answering.
- Nothing migrates the database on deploy: run `drizzle-kit migrate` before merging.
- **Log `reason(error)`, never the error.** A database error quotes the payments it
  was writing.
- **Banks are connected on the web only**, and the callback finishes a link only for
  the member signed in to that browser.
- **`/connect` is for people who find computers hard**, the one place where copy
  explains: one action per line, and buttons named and drawn as Enable Banking shows
  them. When its pages change, change the guide.
- **The bank application is restricted**: Enable Banking returns only accounts linked
  to it by their own holder. So each member has an account there, the owner shares the
  application with it by hand and marks it in Settings (`lib/api/bank-access.ts`).
  A full contract would make steps 1 to 3 of the guide unnecessary.

`just sobra` runs it all with a practice bank (`scripts/practice-bank.ts`), which
speaks Enable Banking's protocol. `SOBRA_REAL_BANKS=1 just sobra` uses the real one.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
