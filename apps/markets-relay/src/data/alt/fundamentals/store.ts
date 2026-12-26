import { dataSql } from "../../store";
import type { FactRow, TagFacts } from "./facts";
import type { Metrics } from "./metrics";

/** Company facts by CIK: Postgres when the archive is on, otherwise this process. */
export type Company = { name: string; metrics: Metrics | null; at: number };
const memory = new Map<string, Company & { facts: TagFacts[] }>();

const list = (values: string[]) => JSON.stringify(values);

export async function saveCompany(
  cik: string,
  name: string,
  facts: TagFacts[],
  metrics: Metrics | null,
) {
  const sql = dataSql();
  if (!sql) {
    memory.set(cik, { name, metrics, facts, at: Date.now() });
    return;
  }
  const rows = JSON.stringify(facts);
  await sql.begin(async (tx) => {
    await tx`DELETE FROM sec_facts WHERE cik = ${cik}`;
    await tx`
      INSERT INTO sec_facts (cik, tag, unit, rows)
      SELECT ${cik}, item->>'tag', item->>'unit', item->'rows'
      FROM jsonb_array_elements(${rows}::text::jsonb) AS item`;
    await tx`
      INSERT INTO sec_companies (cik, name, metrics, fetched_at)
      VALUES (${cik}, ${name}, ${JSON.stringify(metrics)}::text::jsonb, now())
      ON CONFLICT (cik) DO UPDATE SET name = EXCLUDED.name,
        metrics = EXCLUDED.metrics, fetched_at = EXCLUDED.fetched_at`;
  });
}

/** When each stored company was last read from the SEC. */
export async function companyAges(): Promise<Map<string, number>> {
  const sql = dataSql();
  if (!sql)
    return new Map([...memory].map(([cik, company]) => [cik, company.at]));
  const rows = await sql<{ cik: string; fetched_at: Date }[]>`
    SELECT cik, fetched_at FROM sec_companies`;
  return new Map(rows.map((row) => [row.cik, row.fetched_at.getTime()]));
}

export async function companies(): Promise<Map<string, Company>> {
  const sql = dataSql();
  if (!sql) return new Map(memory);
  const rows = await sql<
    { cik: string; name: string; metrics: Metrics | null; fetched_at: Date }[]
  >`SELECT cik, name, metrics, fetched_at FROM sec_companies`;
  return new Map(
    rows.map((row) => [
      row.cik,
      { name: row.name, metrics: row.metrics, at: row.fetched_at.getTime() },
    ]),
  );
}

export async function readFacts(
  ciks: string[],
  tags: string[],
  since: string,
): Promise<Map<string, TagFacts[]>> {
  const sql = dataSql();
  const out = new Map<string, TagFacts[]>();
  const add = (cik: string, item: TagFacts) => {
    const rows = item.rows.filter((row: FactRow) => row[1] >= since);
    if (rows.length) out.set(cik, [...(out.get(cik) ?? []), { ...item, rows }]);
  };
  if (!sql) {
    for (const cik of ciks)
      for (const item of memory.get(cik)?.facts ?? [])
        if (tags.includes(item.tag)) add(cik, item);
    return out;
  }
  const rows = await sql<
    { cik: string; tag: string; unit: string; rows: FactRow[] }[]
  >`
    SELECT cik, tag, unit, rows FROM sec_facts
    WHERE cik IN (SELECT jsonb_array_elements_text(${list(ciks)}::text::jsonb))
      AND tag IN (SELECT jsonb_array_elements_text(${list(tags)}::text::jsonb))`;
  for (const { cik, ...item } of rows) add(cik, item);
  return out;
}
