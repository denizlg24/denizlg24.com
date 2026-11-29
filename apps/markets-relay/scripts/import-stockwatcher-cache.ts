import { SQL } from "bun";
import { ensureSchema } from "../src/archive/db";

/**
 * Copies Stockwatcher's `stockwatcher_alt_cache` into the relay's
 * `data_documents`, so the history Stockwatcher accrued (IBKR borrow points,
 * App Store snapshots, immutable filings) carries over; Stockwatcher's own
 * computed results stay behind. A row the relay
 * already holds with a newer fetch is kept. Dry run unless `--execute`.
 *
 *   STOCKWATCHER_DATABASE_URL=… MARKETS_ARCHIVE_DATABASE_URL=… \
 *     bun scripts/import-stockwatcher-cache.ts [--execute]
 */
const execute = process.argv.includes("--execute");
const from = process.env.STOCKWATCHER_DATABASE_URL;
const to = process.env.MARKETS_ARCHIVE_DATABASE_URL;
if (!from || !to)
  throw new Error(
    "STOCKWATCHER_DATABASE_URL and MARKETS_ARCHIVE_DATABASE_URL are required",
  );

const source = new SQL({ url: from, max: 2 });
const target = new SQL({ url: to, max: 2 });
const BATCH = 200;
/** Stockwatcher's own computed results; they live in its Redis now. */
const SKIP = ["rels", "rels-custom"];

const summary = await source<{ source: string; rows: number; bytes: number }[]>`
  SELECT source, count(*)::int AS rows, sum(pg_column_size(payload))::int AS bytes
  FROM stockwatcher_alt_cache WHERE NOT (source = ANY(${SKIP}))
  GROUP BY source ORDER BY source`;
for (const row of summary)
  console.log(
    `${row.source.padEnd(32)} ${String(row.rows).padStart(7)} rows ${(row.bytes / 1e6).toFixed(1).padStart(8)} MB`,
  );

if (!execute) {
  console.log("Dry run. Pass --execute to copy.");
  process.exit(0);
}

await ensureSchema(target);
let copied = 0;
let after = { source: "", key: "" };
for (;;) {
  const rows = await source<
    { source: string; key: string; payload: unknown; fetched_at: Date }[]
  >`
    SELECT source, key, payload, fetched_at FROM stockwatcher_alt_cache
    WHERE (source, key) > (${after.source}, ${after.key})
      AND NOT (source = ANY(${SKIP}))
    ORDER BY source, key LIMIT ${BATCH}`;
  const last = rows.at(-1);
  if (!last) break;
  for (const row of rows) {
    const text = JSON.stringify(row.payload);
    const hash = new Bun.CryptoHasher("sha256").update(text).digest("hex");
    await target`
      INSERT INTO data_documents (source, key, payload, hash, fetched_at)
      VALUES (${row.source}, ${row.key}, ${text}::text::jsonb, ${hash}, ${row.fetched_at})
      ON CONFLICT (source, key) DO UPDATE
      SET payload = EXCLUDED.payload, hash = EXCLUDED.hash,
        fetched_at = EXCLUDED.fetched_at
      WHERE data_documents.fetched_at < EXCLUDED.fetched_at`;
  }
  copied += rows.length;
  after = { source: last.source, key: last.key };
  console.log(`copied ${copied}`);
}
console.log(`done: ${copied} rows`);
await source.close();
await target.close();
