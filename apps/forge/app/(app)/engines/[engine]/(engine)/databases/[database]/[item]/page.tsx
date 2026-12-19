"use client";

import {
  ConsolePage,
  ConsoleSection,
  ConsoleTitle,
  EmptyLine,
  LoadFailure,
  MetaDot,
} from "@repo/console/page";
import type { MongoFindResult, PgQueryResult } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Skeleton } from "@repo/ui/skeleton";
import { cn } from "@repo/ui/utils";
import {
  ChevronLeft,
  ChevronRight,
  KeyRound,
  Loader2,
  Play,
  SquareTerminal,
  Table2,
} from "lucide-react";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { DocumentList } from "@/components/json-view";
import { formatCount } from "@/components/marks";
import { ResultGrid } from "@/components/result-grid";
import { api, errorMessage } from "@/lib/api";
import { engineById } from "@/lib/engines";
import { chipFilterValue, mongoFields, parseMongoJson } from "@/lib/mongo";
import { pgTableQuery, SLOW_MS, tableKey } from "@/lib/queries";
import { useQuery } from "@/lib/query";
import { queryHref, quoteIdent } from "@/lib/sql";

function PostgresTable({
  database,
  table,
}: {
  database: string;
  table: string;
}) {
  const detail = useQuery(pgTableQuery, tableKey(database, table), {
    intervalMs: SLOW_MS,
  });
  const [preview, setPreview] = useState<PgQueryResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const select = `select *\nfrom ${quoteIdent(table)}\nlimit 50;`;

  useEffect(() => {
    let live = true;
    api.postgres
      .query(database, select)
      .then((result) => {
        if (live) setPreview(result);
      })
      .catch((error: unknown) => {
        if (live) setPreviewError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [database, select]);

  const primary = new Set(
    detail.data?.constraints
      .filter((constraint) => constraint.type.toLowerCase().includes("primary"))
      .flatMap((constraint) => constraint.columns) ?? [],
  );

  return (
    <ConsolePage className="gap-8">
      <ConsoleTitle
        crumbs={[
          { href: "/engines", label: "Engines" },
          { href: "/engines/postgres", label: "Postgres" },
          { href: "/engines/postgres/databases", label: "Databases" },
          {
            href: `/engines/postgres/databases/${encodeURIComponent(database)}`,
            label: database,
            mono: true,
          },
        ]}
        title={<span className="font-mono text-2xl">{table}</span>}
        mark={<Table2 className="size-5" />}
        meta={
          detail.data ? (
            <>
              <span>{detail.data.columns.length} columns</span>
              <MetaDot />
              <span>{detail.data.indexes.length} indexes</span>
              <MetaDot />
              <span>{detail.data.constraints.length} constraints</span>
            </>
          ) : null
        }
        actions={
          <Button asChild size="sm" variant="outline">
            <Link href={queryHref(database, [], select)}>
              <SquareTerminal />
              Query
            </Link>
          </Button>
        }
      />

      {detail.data ? (
        <>
          <ConsoleSection label="Columns" count={detail.data.columns.length}>
            <div className="flex flex-col">
              <div className="grid h-8 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem] items-center gap-x-4 border-b text-[11px] font-medium tracking-[0.08em] text-muted-foreground uppercase md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem_minmax(0,1fr)]">
                <span>Column</span>
                <span>Type</span>
                <span>Null</span>
                <span className="hidden md:block">Default</span>
              </div>
              <ul className="flex flex-col divide-y divide-border/60">
                {[...detail.data.columns]
                  .sort((a, b) => a.position - b.position)
                  .map((column) => (
                    <li
                      key={column.name}
                      className="grid min-h-8 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem] items-center gap-x-4 py-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4.5rem_minmax(0,1fr)]"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 font-mono text-[13px] text-accent-strong">
                        {primary.has(column.name) ? (
                          <KeyRound
                            aria-label="Primary key"
                            className="size-3 shrink-0 text-status-warning"
                          />
                        ) : null}
                        <span className="truncate">{column.name}</span>
                      </span>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {column.type}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {column.nullable ? "yes" : "no"}
                      </span>
                      <span className="hidden truncate font-mono text-[11px] text-muted-foreground md:block">
                        {column.default ?? "—"}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          </ConsoleSection>

          <div className="grid gap-10 lg:grid-cols-2">
            <ConsoleSection label="Indexes" count={detail.data.indexes.length}>
              {detail.data.indexes.length === 0 ? (
                <EmptyLine label="No indexes" />
              ) : (
                <ul className="flex flex-col gap-2">
                  {detail.data.indexes.map((index) => (
                    <li key={index.name} className="flex flex-col gap-0.5">
                      <span className="font-mono text-[13px] text-accent-strong">
                        {index.name}
                      </span>
                      <span className="font-mono text-[11px] break-all text-muted-foreground">
                        {index.definition}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </ConsoleSection>
            <ConsoleSection
              label="Constraints"
              count={detail.data.constraints.length}
            >
              {detail.data.constraints.length === 0 ? (
                <EmptyLine label="No constraints" />
              ) : (
                <ul className="flex flex-col divide-y divide-border/60">
                  {detail.data.constraints.map((constraint) => (
                    <li
                      key={constraint.name}
                      className="flex min-w-0 flex-col gap-0.5 py-1.5"
                    >
                      <span className="flex min-w-0 items-baseline gap-3">
                        <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent-strong">
                          {constraint.name}
                        </span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {constraint.type.toLowerCase()}
                        </span>
                      </span>
                      <span
                        title={constraint.columns.join(", ")}
                        className="truncate font-mono text-[11px] text-muted-foreground"
                      >
                        {constraint.columns.join(", ")}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </ConsoleSection>
          </div>
        </>
      ) : detail.loading ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <LoadFailure
          error={detail.error}
          onRetry={() => void detail.reload()}
        />
      )}

      <ConsoleSection
        label="Rows"
        count={preview ? formatCount(preview.rowCount) : undefined}
      >
        {previewError ? (
          <LoadFailure error={previewError} />
        ) : preview ? (
          preview.columns.length === 0 ? (
            <EmptyLine label="No rows" />
          ) : (
            <ResultGrid columns={preview.columns} rows={preview.rows} />
          )
        ) : (
          <Skeleton className="h-40 w-full" />
        )}
      </ConsoleSection>
    </ConsolePage>
  );
}

const PAGE = 20;
const INPUT =
  "h-8 w-full min-w-0 rounded-md border bg-surface/40 px-2.5 font-mono text-[13px] text-accent-strong outline-none transition-colors focus:border-ring/50 dark:bg-surface/30";

function MongoCollection({
  database,
  collection,
}: {
  database: string;
  collection: string;
}) {
  const [filter, setFilter] = useState("{}");
  const [sort, setSort] = useState('{ "_id": -1 }');
  const [skip, setSkip] = useState(0);
  const [result, setResult] = useState<MongoFindResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const filterParse = parseMongoJson(filter);
  const sortParse = parseMongoJson(sort);
  const valid = filterParse.ok && sortParse.ok;

  const find = useCallback(
    async (input: { filter: string; sort: string; skip: number }) => {
      setRunning(true);
      setFailure(null);
      try {
        setResult(
          await api.mongo.find(database, collection, { ...input, limit: PAGE }),
        );
      } catch (error) {
        setFailure(errorMessage(error));
      } finally {
        setRunning(false);
      }
    },
    [database, collection],
  );

  useEffect(() => {
    void find({ filter: "{}", sort: '{ "_id": -1 }', skip: 0 });
  }, [find]);

  const [seen, setSeen] = useState<string[]>([]);
  useEffect(() => {
    const found = mongoFields(result?.documents ?? []);
    setSeen((current) =>
      found.every((field) => current.includes(field))
        ? current
        : [...current, ...found.filter((field) => !current.includes(field))],
    );
  }, [result]);
  const fields = seen;
  const submit = (nextSkip = 0) => {
    if (!valid) return;
    setSkip(nextSkip);
    void find({ filter, sort, skip: nextSkip });
  };
  const addField = (field: string) => {
    const parsed = filterParse.ok ? filterParse.value : {};
    if (field in parsed) return;
    const sample = result?.documents.find((document) => field in document)?.[
      field
    ];
    const next = { ...parsed, [field]: chipFilterValue(sample) };
    setFilter(JSON.stringify(next));
  };

  return (
    <ConsolePage className="gap-6">
      <ConsoleTitle
        crumbs={[
          { href: "/engines", label: "Engines" },
          { href: "/engines/mongodb", label: "MongoDB" },
          { href: "/engines/mongodb/databases", label: "Databases" },
          {
            href: `/engines/mongodb/databases/${encodeURIComponent(database)}`,
            label: database,
            mono: true,
          },
        ]}
        title={<span className="font-mono text-2xl">{collection}</span>}
        mark={<Table2 className="size-5" />}
        meta={
          result ? (
            <>
              <span>{formatCount(result.totalCount)} matching</span>
              <MetaDot />
              <span>{result.durationMs} ms</span>
            </>
          ) : null
        }
      />

      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit(0);
        }}
      >
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] md:items-end">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">Filter</span>
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              spellCheck={false}
              aria-invalid={!filterParse.ok}
              className={cn(
                INPUT,
                !filterParse.ok && "border-status-critical/70",
              )}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">Sort</span>
            <input
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              spellCheck={false}
              aria-invalid={!sortParse.ok}
              className={cn(
                INPUT,
                !sortParse.ok && "border-status-critical/70",
              )}
            />
          </label>
          <Button type="submit" size="sm" disabled={!valid || running}>
            {running ? <Loader2 className="animate-spin" /> : <Play />}
            Find
          </Button>
        </div>
        {!filterParse.ok || !sortParse.ok ? (
          <p className="font-mono text-xs text-status-critical">
            {!filterParse.ok
              ? filterParse.error
              : sortParse.ok
                ? ""
                : sortParse.error}
          </p>
        ) : null}
        {fields.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">Fields</span>
            {fields.map((field) => (
              <span key={field} className="flex items-center">
                <button
                  type="button"
                  title={`Filter on ${field}`}
                  onClick={() => addField(field)}
                  className="h-6 rounded-l-md bg-surface/70 px-2 font-mono text-[11px] text-accent-strong transition-colors hover:bg-surface dark:bg-surface"
                >
                  {field}
                </button>
                <button
                  type="button"
                  title={`Sort by ${field}, newest first`}
                  aria-label={`Sort by ${field}`}
                  onClick={() => setSort(JSON.stringify({ [field]: -1 }))}
                  className="h-6 rounded-r-md border-l border-background bg-surface/70 px-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong dark:bg-surface"
                >
                  ↓
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </form>

      {failure ? <LoadFailure error={failure} /> : null}
      {result ? (
        result.documents.length === 0 ? (
          <EmptyLine label="No documents match" />
        ) : (
          <div className="flex flex-col gap-3">
            <DocumentList documents={result.documents} />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="font-mono tabular-nums">
                {skip + 1}–{skip + result.documents.length} of{" "}
                {formatCount(result.totalCount)}
              </span>
              <span className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={skip === 0 || running}
                  onClick={() => submit(Math.max(0, skip - PAGE))}
                >
                  <ChevronLeft />
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={skip + PAGE >= result.totalCount || running}
                  onClick={() => submit(skip + PAGE)}
                >
                  Next
                  <ChevronRight />
                </Button>
              </span>
            </div>
          </div>
        )
      ) : running ? (
        <Skeleton className="h-48 w-full" />
      ) : null}
    </ConsolePage>
  );
}

function ItemDetail() {
  const params = useParams<{
    engine: string;
    database: string;
    item: string;
  }>();
  const engine = engineById(params.engine);
  if (!engine?.browsable) notFound();
  const database = decodeURIComponent(params.database);
  const item = decodeURIComponent(params.item);
  return engine.id === "postgres" ? (
    <PostgresTable database={database} table={item} />
  ) : (
    <MongoCollection database={database} collection={item} />
  );
}

export default function ItemPage() {
  return (
    <Suspense>
      <ItemDetail />
    </Suspense>
  );
}
