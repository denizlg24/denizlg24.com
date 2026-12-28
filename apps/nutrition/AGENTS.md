# Nutrition API

Bun + Elysia food catalogue. Sources, imports and commands are in `README.md`.

- Barcodes are stored as GTIN-14 (`@repo/macros-core/barcode`). Compare a
  scanned code through `barcodeLookupKeys` / `normalizeBarcode`; Macros'
  `foods.barcode` still holds legacy spellings.
- Imports upsert by barcode; never delete and reinsert. Macros stores these item
  ids and refetches nutrition through them. A row a source drops is quarantined
  (`withdrawn_by_source`), a duplicate is `merged_into` its survivor, a takedown
  is `removed_at`; all stay readable by id.
- This API is the only writer of its Meilisearch index. The cloud's own
  Postgres-to-Meilisearch collection for `items` is disabled on purpose:
  enabling it re-adds merged and quarantined rows. Run
  `bun run search:sync -- --prune` after any import.
- Search answers are cached in Redis under an index generation that
  `SearchIndexer.index` and `search:sync` bump. A script that edits Postgres any
  other way shows up only when the cache expires, unless `search:sync` follows.
- Nothing migrates production on deploy. Run `bun run db:migrate` (it uses
  `.env.nutrition`) before merging a schema change.
- NEVO and Fineli are deliberately absent: NEVO's licence forbids altering the
  data and Fineli refuses scripted downloads.
- Takedown rules are in `apps/macros/lib/moderation/AGENTS.md`.
