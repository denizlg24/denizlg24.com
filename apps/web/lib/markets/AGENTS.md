# Markets

The pure engine is `packages/markets`; this directory persists it. Everything is
in USD: there is no FX in the engine, so never label a figure with another
currency.

- **Positions are signed and `costBasis === avgCost * quantity`.** A short has
  negative quantity and basis, which makes `marketValue - costBasis` right for
  both sides without a branch.
- Shorting is opt-in per portfolio. With `allowShorts` off, `applyTrade` clamps a
  sell to what is held, so old portfolios replay unchanged.
- Fills are simulated by `runOrderEngine` on the markets job, so latency is the
  job's interval. A well-formed order the book refuses is 422.
- The trigger check reads the bar's range, not just the quote, so a stop crossed
  between two runs still fills. The placement day is excluded: a daily bar has no
  time of day and would fill a 3pm stop on the morning's low.
- **`syncPortfolioActions` may delete only what is not in `LEDGER_SOURCES`.** A new
  automated trade source must be added there, or the next sync wipes it.
- Borrow ids are deterministic and upserted on `actionKey`; charging a day twice
  is the failure to avoid.
- A margin call is reported, never acted on, so a stale quote cannot sell the book.
- The equity curve must reach today (`performanceDates`), priced from the live
  quote, because today's daily bar does not exist until after the close.
- The intraday curve is observed, not rebuilt: `MarketPortfolioValuePoint` records
  a value whenever something priced the book. Rebuilding would cost a relay
  request per holding per minute.
