import type { SQL } from "bun";

/**
 * Durable storage for every document the data layer fetches. `data_documents`
 * holds the current copy of each (source, key); `data_versions` keeps every
 * distinct payload a refreshing document has had, so the relay archives the
 * history of sources that publish only a current view. Without a database the
 * documents live in memory and nothing is archived.
 */
export const dataSchema = [
  `CREATE TABLE IF NOT EXISTS data_documents (
    source text NOT NULL,
    key text NOT NULL,
    payload jsonb NOT NULL,
    hash text NOT NULL,
    fetched_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (source, key)
  )`,
  `CREATE INDEX IF NOT EXISTS data_documents_fetched_at ON data_documents (source, fetched_at DESC)`,
  `CREATE TABLE IF NOT EXISTS data_versions (
    source text NOT NULL,
    key text NOT NULL,
    fetched_at timestamptz NOT NULL,
    hash text NOT NULL,
    payload jsonb NOT NULL,
    PRIMARY KEY (source, key, fetched_at)
  )`,
  `CREATE INDEX IF NOT EXISTS data_versions_recent ON data_versions (fetched_at DESC)`,
  `CREATE TABLE IF NOT EXISTS sec_companies (
    cik text PRIMARY KEY,
    name text NOT NULL,
    metrics jsonb,
    fetched_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS sec_facts (
    cik text NOT NULL,
    tag text NOT NULL,
    unit text NOT NULL,
    rows jsonb NOT NULL,
    PRIMARY KEY (cik, tag)
  )`,
  `CREATE TABLE IF NOT EXISTS option_days (
    symbol text NOT NULL,
    day date NOT NULL,
    summary jsonb NOT NULL,
    contracts jsonb,
    PRIMARY KEY (symbol, day)
  )`,
  `CREATE INDEX IF NOT EXISTS option_days_day ON option_days (day DESC)`,
];

/** Larger payloads keep only their current copy; their history lives in purpose-built documents. */
const VERSION_MAX_BYTES = 1_000_000;

export type StoredDocument = { value: unknown; fetchedAt: number };

let sql: SQL | null = null;
const memory = new Map<string, StoredDocument>();
const id = (source: string, key: string) => `${source}\u0000${key}`;

export function attachDataStore(connection: SQL) {
  sql = connection;
}

export const dataStoreDurable = () => sql !== null;
/** The archive connection for tables of their own; null when documents live in memory. */
export const dataSql = () => sql;

const hashOf = (text: string) =>
  new Bun.CryptoHasher("sha256").update(text).digest("hex");

export async function readDocument(
  source: string,
  key: string,
): Promise<StoredDocument | null> {
  if (!sql) return memory.get(id(source, key)) ?? null;
  const [row] = await sql<{ payload: unknown; fetched_at: Date }[]>`
    SELECT payload, fetched_at FROM data_documents
    WHERE source = ${source} AND key = ${key}`;
  return row
    ? { value: row.payload, fetchedAt: row.fetched_at.getTime() }
    : null;
}

export async function writeDocument(
  source: string,
  key: string,
  value: unknown,
  options: { versions?: boolean } = {},
) {
  if (!sql) {
    memory.set(id(source, key), { value, fetchedAt: Date.now() });
    return;
  }
  const text = JSON.stringify(value);
  const hash = hashOf(text);
  const [previous] = await sql<{ hash: string }[]>`
    UPDATE data_documents SET fetched_at = now()
    WHERE source = ${source} AND key = ${key} AND hash = ${hash}
    RETURNING hash`;
  if (previous) return;
  await sql`
    INSERT INTO data_documents (source, key, payload, hash, fetched_at)
    VALUES (${source}, ${key}, ${text}::text::jsonb, ${hash}, now())
    ON CONFLICT (source, key)
    DO UPDATE SET payload = EXCLUDED.payload, hash = EXCLUDED.hash,
      fetched_at = EXCLUDED.fetched_at`;
  if (options.versions !== false && text.length <= VERSION_MAX_BYTES)
    await sql`
      INSERT INTO data_versions (source, key, fetched_at, hash, payload)
      VALUES (${source}, ${key}, now(), ${hash}, ${text}::text::jsonb)
      ON CONFLICT DO NOTHING`;
}

/** Current documents of one source whose key starts with `prefix`. */
export async function listDocuments(
  source: string,
  prefix: string,
  since?: Date,
): Promise<{ key: string; value: unknown; fetchedAt: number }[]> {
  if (!sql) {
    const out: { key: string; value: unknown; fetchedAt: number }[] = [];
    for (const [entry, doc] of memory) {
      const [docSource, key = ""] = entry.split("\u0000");
      if (docSource !== source || !key.startsWith(prefix)) continue;
      if (since && doc.fetchedAt < since.getTime()) continue;
      out.push({ key, ...doc });
    }
    return out;
  }
  const rows = await sql<{ key: string; payload: unknown; fetched_at: Date }[]>`
    SELECT key, payload, fetched_at FROM data_documents
    WHERE source = ${source} AND starts_with(key, ${prefix})
      AND fetched_at >= ${since ?? new Date(0)}`;
  return rows.map((row) => ({
    key: row.key,
    value: row.payload,
    fetchedAt: row.fetched_at.getTime(),
  }));
}

/** Archived payloads of one document, newest first. */
export async function documentVersions(
  source: string,
  key: string,
  limit: number,
): Promise<{ fetchedAt: number; value: unknown }[]> {
  if (!sql) return [];
  const rows = await sql<{ payload: unknown; fetched_at: Date }[]>`
    SELECT payload, fetched_at FROM data_versions
    WHERE source = ${source} AND key = ${key}
    ORDER BY fetched_at DESC LIMIT ${limit}`;
  return rows.map((row) => ({
    fetchedAt: row.fetched_at.getTime(),
    value: row.payload,
  }));
}
