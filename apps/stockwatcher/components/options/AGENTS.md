# Options and the IBKR feeds

The maths is in `lib/options*.ts` and `lib/option-*.ts`: pure, and shared with the
assistant's options tools.

- **Option volume has no side.** Yahoo has no trade tape, so nothing built on it (OFLO,
  OMON) may say buying, selling or sweeps.
- **Trades come from the owner's own ThetaData plan and IBKR login.** The owner decided to
  share them with everyone who signs in while that is the family and nothing is sold:
  revisit it before either changes. Every route that can name a relay dataset asks
  `mayReadDataset` (`lib/licensed-data.ts`), which refuses the anonymous preview. The
  assistant has no tool for them.
- "Bought" means at or above the ask, never that a position was opened. Net premium
  leaves out multi-leg orders.
- `bandOf` in `lib/option-trades.ts` mirrors the relay's `tape/bands.ts`: change both.
- Dealer exposure assumes dealers long calls and short puts: always label it an estimate.
- **Never splice AlphaQuery's IV history onto the relay's archive.** They are measured
  differently and the join reads as a move. Show the sample length beside an IV rank.
- `comparedWith` is null until the relay has archived an earlier chain; hide the change
  columns then.
- **The live IBKR feeds can be off.** Anything that names their codes (`ibkrFunctions`,
  `ibkrMarketTab`) asks `useIbkr()` first; the landing page, help and suggestions never
  list them. A null bid and ask means nobody is quoting: show the previous close as such.
