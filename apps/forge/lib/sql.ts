const KEYWORDS = [
  "select",
  "from",
  "where",
  "and",
  "or",
  "not",
  "null",
  "is",
  "in",
  "like",
  "ilike",
  "order by",
  "group by",
  "having",
  "limit",
  "offset",
  "join",
  "left join",
  "inner join",
  "on",
  "as",
  "distinct",
  "count(*)",
  "now()",
  "interval",
  "desc",
  "asc",
  "explain analyze",
  "with",
  "case",
  "when",
  "then",
  "else",
  "end",
  "update",
  "set",
  "delete from",
  "insert into",
  "values",
  "returning",
] as const;

export interface SqlTable {
  name: string;
  schema?: string;
  rowEstimate?: number;
  sizeBytes?: number;
}

/** Postgres identifiers that need no quoting: lower case, no keywords' worry here. */
export function quoteIdent(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name)
    ? name
    : `"${name.replaceAll('"', '""')}"`;
}

export function qualified(table: SqlTable): string {
  return table.schema && table.schema !== "public"
    ? `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`
    : quoteIdent(table.name);
}

/** A useful first query: the newest rows of the biggest table, or a catalogue read. */
export function starterQuery(tables: readonly SqlTable[]): string {
  const largest = [...tables].sort(
    (a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0),
  )[0];
  if (!largest) {
    return "select table_schema, table_name\nfrom information_schema.tables\nwhere table_schema not in ('pg_catalog', 'information_schema')\norder by 1, 2;";
  }
  return `select *\nfrom ${qualified(largest)}\nlimit 50;`;
}

export function queryHref(
  database: string,
  tables: readonly SqlTable[],
  sql?: string,
): string {
  const params = new URLSearchParams({ db: database });
  params.set("sql", sql ?? starterQuery(tables));
  return `/engines/postgres/query?${params.toString()}`;
}

export interface SqlSuggestion {
  /** What replaces the word at the caret. */
  insert: string;
  label: string;
  kind: "table" | "column" | "keyword";
  detail?: string;
}

/** The identifier fragment ending at `caret`, and where it starts. */
export function wordAt(
  text: string,
  caret: number,
): { word: string; start: number } {
  let start = caret;
  while (start > 0 && /[A-Za-z0-9_.(*]/.test(text.charAt(start - 1))) {
    start -= 1;
  }
  return { word: text.slice(start, caret), start };
}

/** The keyword before the current word, lowercased: decides tables versus columns. */
function previousKeyword(text: string, start: number): string | null {
  const before = text.slice(0, start).toLowerCase();
  const match = before.match(/([a-z]+)\s*(?:[a-z0-9_."]+\s*,\s*)*$/);
  return match?.[1] ?? null;
}

const TABLE_CONTEXT = new Set(["from", "join", "into", "update", "table"]);

/**
 * Suggestions for the word at the caret, best first: after FROM/JOIN/INTO the
 * tables, elsewhere columns of the tables the query already names, then
 * keywords. Prefix matches rank above substring matches.
 */
export function sqlSuggestions(
  text: string,
  caret: number,
  tables: readonly SqlTable[],
  columns: Readonly<Record<string, readonly string[]>>,
  limit = 8,
): SqlSuggestion[] {
  const { word, start } = wordAt(text, caret);
  if (word.length === 0) return [];
  const needle = word.toLowerCase();
  const keyword = previousKeyword(text, start);
  const wantsTable = keyword !== null && TABLE_CONTEXT.has(keyword);

  const mentioned = tables.filter((table) =>
    new RegExp(`\\b${table.name.replace(/[^A-Za-z0-9_]/g, "")}\\b`, "i").test(
      text,
    ),
  );
  const tableSuggestions: SqlSuggestion[] = tables.map((table) => ({
    insert: qualified(table),
    label: table.name,
    kind: "table",
    detail:
      table.rowEstimate !== undefined
        ? `~${table.rowEstimate.toLocaleString()} rows`
        : undefined,
  }));
  const columnSuggestions: SqlSuggestion[] = (
    mentioned.length > 0 ? mentioned : tables
  ).flatMap((table) =>
    (columns[table.name] ?? []).map((column) => ({
      insert: quoteIdent(column),
      label: column,
      kind: "column" as const,
      detail: table.name,
    })),
  );
  const keywordSuggestions: SqlSuggestion[] = KEYWORDS.map((entry) => ({
    insert: entry,
    label: entry,
    kind: "keyword",
  }));

  const pools = wantsTable
    ? [tableSuggestions, keywordSuggestions]
    : [columnSuggestions, tableSuggestions, keywordSuggestions];

  const seen = new Set<string>();
  const ranked: { suggestion: SqlSuggestion; score: number }[] = [];
  pools.forEach((pool, poolIndex) => {
    for (const suggestion of pool) {
      const label = suggestion.label.toLowerCase();
      if (label === needle) continue;
      const prefix = label.startsWith(needle);
      if (!prefix && !label.includes(needle)) continue;
      const key = `${suggestion.kind}:${suggestion.insert}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ranked.push({
        suggestion,
        score: poolIndex * 10 + (prefix ? 0 : 5) + label.length / 1_000,
      });
    }
  });
  return ranked
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((entry) => entry.suggestion);
}

/** Text with the word at the caret replaced, and where the caret lands. */
export function applySuggestion(
  text: string,
  caret: number,
  insert: string,
): { text: string; caret: number } {
  const { start } = wordAt(text, caret);
  const next = `${text.slice(0, start)}${insert}${text.slice(caret)}`;
  return { text: next, caret: start + insert.length };
}

/** The statement under the caret when the editor holds several, split on `;`. */
export function statementAt(text: string, caret: number): string {
  let start = 0;
  let last = "";
  for (const part of text.split(";")) {
    const end = start + part.length;
    if (part.trim()) {
      if (caret <= end + 1) return part.trim();
      last = part.trim();
    }
    start = end + 1;
  }
  return last;
}
