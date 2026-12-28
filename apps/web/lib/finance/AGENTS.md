# Finance

`fetch-budget.ts` is the provider call budget, not money. Budgeting is
`envelope-math.ts` (pure), `envelopes.ts`, `budget-*.ts` and `budget.ts`. The
finance and brokerage syncs run from PiCron through `/api/jobs/*`.

## Currency

- Never sum `amountMinor` across currencies. Convert with the dated FX snapshots
  and report what has no rate in `unconvertedByCurrency`, never at par.
- An envelope is always in the base currency, because its spend is measured from
  base-converted rows. `rebaseEnvelope` converts it when the base setting changes.

## Envelopes

- A category belongs to at most one active envelope, uncategorized rows included
  (`assertEnvelopeCategoriesFree`). Mongo cannot express this as an index.
- Spend is net of refunds. Income that pays a rule has no category in the budget
  ledger, or a parent's transfer filed under "Health" reads as a refund.
- Rollover is recomputed from the ledger, never stored: late bank rows and
  recategorizations change past periods. `surplus` absorbs an overspend, `both`
  carries it, `none` is the default.
- Sinking-fund contributions are recorded by the owner; no bank row shows them.
- **A budget month is the pay cycle**: payday to the day before the next
  (`salaryPaydays`, `payCycleBounds`). `periodStartDay` drives quarterly and
  yearly envelopes, and monthly ones only while no salary rule exists.
- Totals are per budget month: `plannedMinor` is every limit's monthly equivalent
  plus the cycle's sinking contributions.

## Matching

- One transfer can prepay several occurrences of a rule. `prepaidCoverage`
  derives that on every read and never links it; covered occurrences leave
  `ledger.rows` and stay in `allRows`.
- The reconciler and `prepaidCoverage` share one identity test,
  `sharesIdentity`. Change it once, for both.
- Match names through `identityDescriptor` on the raw `descriptor`: NFKD leaves
  `ø` and `æ` whole, so `normalizeFinanceDescriptor` breaks Danish shop names.
  Never change the latter; it keys fingerprints and synthetic ids.

## Alerts and coach

- Alerts are derived and idempotent by `key`; anything not derived again is
  resolved. Acknowledging records the severity, so a worse condition reopens it.
- Detectors about a projection (missing income, a rule charging more) read
  `ledger.allRows`. `rows` drops exactly the rows they need.
- The alert pass ends `runFinanceCron` and must not fail it.
- The coach model gets precomputed figures, does no arithmetic and never sees the
  ledger. A suggestion naming an unknown envelope or category is dropped, and one
  that cannot be applied must be `advice`.
- `reallocate` converts between the two envelopes' cadences to keep the annual sum.
- A well-formed suggestion the budget refuses is 422, not 400.

## Payroll and hours

- **A payout is a recurring rule with `payout` set, and its amount is computed**
  (`payouts.ts`). The rule's `amountMinor` is rewritten to the next estimate, so
  editing it by hand does nothing lasting.
- The pay period closes on `cycleCloseDay`. The first scheduled payout starts at
  `employmentStart`, so anchor the rule on the first real payout date.
- The arithmetic is `@repo/utils` `payroll.ts`, shared with the form previews.
  Deduction lines apply in order, because each can shrink the next one's base.
- A shift counts on the job-local day it starts (`WorkSession.day`), so changing a
  job's timezone re-keys its shifts. Worked time is derived, never stored.
- One open shift is a unique sparse index on `openKey`; a partial index cannot
  filter on `$exists: false`.
- Hour changes re-project in `after()`. Rule saves never carry payout overrides.
- A payout with nothing to pay is not projected: a zero row never matches a bank
  row and sits there until marked missed.
- `/admin/hours` is an installable web app with its own manifest, rendering the
  same component as the dashboard page.
