# Credits and billing

## The ledger

- **Credits are a Postgres ledger and the only hard limit.** Stripe takes money and never
  blocks usage. Every new model call must `reserve` a hold and `meter` the gateway's
  reported cost, or it is free.
- A tool that calls a model inside a request adds its cost with `addScopedStep` inside
  `withCostScope`, and calls `guardScopedSpend` first.
- A chat turn is budgeted per step (`budget.ts`): the hold grows before every further
  step, and the turn stops with `metadata.stopped = "credits"` when the account cannot
  cover it. Without this a long turn spends far past its first hold.
- Per-user AI Gateway keys (`ai-keys.ts`) are a backstop, not the meter. Supply-chain
  extraction stays on the app's key because its results are shared across users.
- Old `polar:` ledger rows are valid purchases. Leave them.

## Stripe

- **Stripe Managed Payments makes Stripe the merchant of record**, so it handles tax,
  receipts and disputes. It refuses `automatic_tax`, `tax_id_collection`,
  `invoice_creation`, `customer_update`, payment-method and statement-descriptor
  parameters, and it refuses Elements for checkout: keep the embedded page.
- The Checkout session is created by the browser on `/purchases/checkout`, never on
  render, or a prefetch would create one.
- **Only the webhook grants credits** (`webhook-core.ts`). The page polls
  `/api/billing/session` and `arrival.ts` words the result: `no_payment_required` is a
  success, only `expired` is a failure, and an unreadable status is answered from the
  ledger, never with "nothing was charged".
- Refunds reverse credits in proportion to the charge, tax included. A withdrawn dispute
  reverses the whole pack, a reinstated one restores it. A pack a promotion code made
  free is never reversed.
- Session ids contain underscores (`cs_test_…`). A stricter id pattern makes every poll a
  400 and every purchase read as failed.
- Packs are active prices with `metadata.credits` and an eligible tax code, created by
  `scripts/stripe-setup.ts` from `packs.ts`. The LaTeX app sells in the same Stripe
  account under `latex_credits`: keep the keys different.
- Every route goes through `billingGuard` and resolves the customer from
  `stockwatcher_stripe_customers`, never from the request.
- Not checked against live Checkout: which saved cards it offers, and which address an
  invoice takes. The page promises neither.
- The ledger tests need a disposable `STOCKWATCHER_TEST_DATABASE_URL`.
