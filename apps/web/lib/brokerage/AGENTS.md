# Brokerage holdings

The IBKR Flex statement is the source of truth. Yahoo quotes only reprice the
latest snapshot on read.

- The Yahoo line is resolved at sync (`resolve-quote-lines.ts`) and stamped on the
  newest snapshot. Resolution never fails the sync; a position without one shows
  its statement price.
- A mapped ticker can be a dead line. Yahoo keys secondary-currency Euronext lines
  as `BASE-CCY.SUFFIX`, so a default line that is stale or in the wrong currency
  is replaced by that form only when it is live in the right one. An inconclusive
  probe keeps the default.
- London, Johannesburg and Tel Aviv quote in minor units: `quoteScale` is 100 and
  they never use the `-CCY` form.
- A live price counts only when its currency equals `quoteCurrency`.
- Live NAV is the statement NAV plus repricing deltas, not cash plus positions, so
  accruals survive. Cumulative return stays IBKR's own.
- Finance net worth (`getLatestBrokerageValuation`) uses the statement NAV.
