"use client";

import { formatBytes } from "@repo/cloud-ui/format";
import { Combobox } from "@repo/console/combobox";
import { ConsoleSection, LABEL_CLASS } from "@repo/console/page";
import { matchesQuery } from "@repo/console/search";
import { useUrlState } from "@repo/console/use-url-state";
import type { PgQueryResult } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Kbd } from "@repo/ui/kbd";
import { cn } from "@repo/ui/utils";
import {
  ChevronDown,
  Columns3,
  Database,
  History,
  Loader2,
  Play,
  Search,
  Table2,
  TriangleAlert,
  Type,
} from "lucide-react";
import { notFound, useParams } from "next/navigation";
import {
  type KeyboardEvent,
  Suspense,
  useEffect,
  useRef,
  useState,
} from "react";
import { formatCount } from "@/components/marks";
import { ResultGrid } from "@/components/result-grid";
import { api, errorMessage } from "@/lib/api";
import {
  ALL,
  pgDatabasesQuery,
  pgTableQuery,
  pgTablesQuery,
  SLOW_MS,
  tableKey,
} from "@/lib/queries";
import { useQuery } from "@/lib/query";
import {
  applySuggestion,
  qualified,
  type SqlSuggestion,
  sqlSuggestions,
  starterQuery,
  statementAt,
} from "@/lib/sql";

const HISTORY_LIMIT = 20;
const DESTRUCTIVE = /^\s*(drop|truncate|delete|alter|update|grant|revoke)\b/i;

function historyKey(database: string) {
  return `deniz-forge-sql-history:${database}`;
}

function readHistory(database: string): string[] {
  try {
    const raw = window.localStorage.getItem(historyKey(database));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function writeHistory(database: string, entries: string[]) {
  try {
    window.localStorage.setItem(historyKey(database), JSON.stringify(entries));
  } catch {}
}

/** Columns of the tables a query names, loaded as they appear in the text. */
function useMentionedColumns(
  database: string | null,
  text: string,
  tables: readonly { name: string }[],
): Record<string, string[]> {
  const [columns, setColumns] = useState<Record<string, string[]>>({});
  const mentioned = tables
    .filter((table) =>
      new RegExp(`\\b${table.name.replace(/[^A-Za-z0-9_]/g, "")}\\b`, "i").test(
        text,
      ),
    )
    .slice(0, 6)
    .map((table) => table.name);
  const signature = mentioned.join(",");

  useEffect(() => {
    if (!database || !signature) return;
    let live = true;
    for (const name of signature.split(",")) {
      const key = tableKey(database, name);
      void pgTableQuery.load(key).then(() => {
        const detail = pgTableQuery.snapshot(key).data;
        if (!live || !detail) return;
        setColumns((current) =>
          current[name]
            ? current
            : {
                ...current,
                [name]: detail.columns.map((column) => column.name),
              },
        );
      });
    }
    return () => {
      live = false;
    };
  }, [database, signature]);

  return columns;
}

const SUGGESTION_ICON: Record<SqlSuggestion["kind"], typeof Table2> = {
  table: Table2,
  column: Columns3,
  keyword: Type,
};

function QueryConsole() {
  const params = useParams<{ engine: string }>();
  const url = useUrlState();
  const databases = useQuery(pgDatabasesQuery, ALL, { intervalMs: SLOW_MS });
  const requested = url.get("db");
  const fallback =
    [...(databases.data ?? [])]
      .filter((database) => !database.isProtected)
      .sort((a, b) => b.sizeBytes - a.sizeBytes)[0]?.name ??
    databases.data?.[0]?.name ??
    null;
  const database = requested || fallback;
  const tables = useQuery(pgTablesQuery, database, { intervalMs: SLOW_MS });
  const tableList = tables.data ?? [];

  const editor = useRef<HTMLTextAreaElement>(null);
  const [sql, setSql] = useState(url.get("sql"));
  const [caret, setCaret] = useState(0);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PgQueryResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [tableFilter, setTableFilter] = useState("");
  const columns = useMentionedColumns(database, sql, tableList);

  useEffect(() => {
    if (database) setHistory(readHistory(database));
  }, [database]);

  useEffect(() => {
    if (sql.trim() === "" && tables.data) setSql(starterQuery(tables.data));
  }, [sql, tables.data]);

  const setUrl = url.set;
  useEffect(() => {
    const timer = setTimeout(() => setUrl({ sql }), 400);
    return () => clearTimeout(timer);
  }, [sql, setUrl]);

  if (params.engine !== "postgres") notFound();

  const suggestions =
    focused && dismissedAt !== caret
      ? sqlSuggestions(sql, caret, tableList, columns)
      : [];
  const statement = (() => {
    const area = editor.current;
    if (area && area.selectionStart !== area.selectionEnd) {
      return sql.slice(area.selectionStart, area.selectionEnd).trim();
    }
    return statementAt(sql, caret);
  })();
  const destructive = DESTRUCTIVE.test(statement);

  const accept = (suggestion: SqlSuggestion) => {
    const next = applySuggestion(sql, caret, suggestion.insert);
    setSql(next.text);
    setCaret(next.caret);
    setActive(0);
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const run = async () => {
    if (!database || !statement || running) return;
    if (destructive && armed !== statement) {
      setArmed(statement);
      return;
    }
    setArmed(null);
    setRunning(true);
    setFailure(null);
    try {
      setResult(await api.postgres.query(database, statement));
      const next = [
        statement,
        ...history.filter((entry) => entry !== statement),
      ].slice(0, HISTORY_LIMIT);
      setHistory(next);
      writeHistory(database, next);
      if (destructive) {
        pgTablesQuery.invalidate(database);
        pgDatabasesQuery.invalidate();
      }
    } catch (error) {
      setResult(null);
      setFailure(errorMessage(error));
    } finally {
      setRunning(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
      return;
    }
    if (suggestions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (index + 1) % suggestions.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(
        (index) => (index - 1 + suggestions.length) % suggestions.length,
      );
    } else if (event.key === "Tab") {
      const choice = suggestions[active] ?? suggestions[0];
      if (choice) {
        event.preventDefault();
        accept(choice);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      setDismissedAt(caret);
    }
  };

  const syncCaret = () => {
    const area = editor.current;
    if (!area) return;
    setCaret(area.selectionStart);
    setActive(0);
  };

  const shownTables = tableList.filter((table) =>
    matchesQuery(tableFilter, [table.name, table.schema]),
  );

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Combobox
            options={(databases.data ?? []).map((entry) => ({
              value: entry.name,
              label: entry.name,
              icon: <Database />,
              hint: formatBytes(entry.sizeBytes),
              group: entry.isProtected ? "System" : "Databases",
            }))}
            value={database ? [database] : []}
            onChange={(value) => {
              const next = value[0];
              if (!next || next === database) return;
              url.set({ db: next, sql: null });
              setSql("");
              setResult(null);
              setFailure(null);
            }}
            placeholder="Database"
            trigger={
              <Button variant="outline" size="sm" className="gap-1.5 font-mono">
                <Database className="size-3.5" />
                {database ?? "Database"}
                <ChevronDown className="size-3 opacity-60" />
              </Button>
            }
          />
          <span className="flex-1" />
          <span className="hidden items-center gap-1 text-[11px] text-muted-foreground sm:flex">
            <Kbd className="h-4 text-[10px]">Tab</Kbd> complete
            <Kbd className="ml-2 h-4 text-[10px]">⌘↵</Kbd> run
          </span>
          <Button
            size="sm"
            onClick={() => void run()}
            disabled={!database || !statement || running}
            variant={armed === statement ? "destructive" : "default"}
          >
            {running ? <Loader2 className="animate-spin" /> : <Play />}
            {armed === statement ? "Run it anyway" : "Run"}
          </Button>
        </div>

        <div className="relative">
          <textarea
            ref={editor}
            value={sql}
            spellCheck={false}
            aria-label="SQL"
            onChange={(event) => {
              setSql(event.target.value);
              setCaret(event.target.selectionStart);
              setActive(0);
              setDismissedAt(null);
              setArmed(null);
            }}
            onKeyDown={onKeyDown}
            onKeyUp={(event) => {
              if (
                ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              ) {
                syncCaret();
              }
            }}
            onClick={syncCaret}
            onFocus={() => setFocused(true)}
            onBlur={() => setTimeout(() => setFocused(false), 120)}
            rows={Math.min(18, Math.max(6, sql.split("\n").length + 1))}
            className="w-full resize-y rounded-md border border-border bg-surface/40 px-3 py-2.5 font-mono text-[13px] leading-relaxed text-accent-strong outline-none transition-colors focus:border-ring/50 dark:bg-surface/30"
          />
          {suggestions.length > 0 ? (
            <div
              role="listbox"
              aria-label="Suggestions"
              className="absolute right-2 bottom-2 z-20 w-72 overflow-hidden rounded-md border bg-popover py-1 shadow-md"
            >
              {suggestions.map((suggestion, index) => {
                const Icon = SUGGESTION_ICON[suggestion.kind];
                return (
                  <div key={`${suggestion.kind}:${suggestion.insert}`}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === active}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        accept(suggestion);
                      }}
                      className={cn(
                        "flex h-7 w-full items-center gap-2 px-2 text-left text-[13px]",
                        index === active
                          ? "bg-surface text-accent-strong"
                          : "text-muted-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate font-mono">
                        {suggestion.label}
                      </span>
                      {suggestion.detail ? (
                        <span className="shrink-0 truncate text-[11px] text-muted-foreground">
                          {suggestion.detail}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {armed === statement && destructive ? (
          <p className="flex items-center gap-2 text-xs text-status-warning">
            <TriangleAlert className="size-3.5" />
            This statement changes data in {database}. Run again to confirm.
          </p>
        ) : null}

        {failure ? (
          <pre className="overflow-x-auto rounded-md border border-status-critical/40 bg-status-critical/5 px-3 py-2 font-mono text-xs whitespace-pre-wrap text-status-critical">
            {failure}
          </pre>
        ) : null}

        {result ? (
          <div className="flex flex-col gap-2">
            <p className="font-mono text-xs tabular-nums text-muted-foreground">
              {formatCount(result.rowCount)} rows · {result.durationMs} ms
              {result.truncated ? " · first 500 shown" : ""}
            </p>
            {result.columns.length > 0 ? (
              <ResultGrid columns={result.columns} rows={result.rows} />
            ) : null}
          </div>
        ) : null}

        {history.length > 0 ? (
          <ConsoleSection label="Recent" count={history.length}>
            <ul className="flex flex-col divide-y divide-border/60">
              {history.map((entry) => (
                <li key={entry}>
                  <button
                    type="button"
                    onClick={() => {
                      setSql(entry);
                      setResult(null);
                      setFailure(null);
                      editor.current?.focus();
                    }}
                    className="flex w-full items-center gap-3 py-1.5 text-left transition-colors hover:bg-surface/60"
                  >
                    <History className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono text-xs text-accent-strong">
                      {entry.replace(/\s+/g, " ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </ConsoleSection>
        ) : null}
      </div>

      <aside className="flex min-w-0 flex-col gap-2">
        <h2 className={cn(LABEL_CLASS, "flex items-center gap-2")}>
          Tables
          <span className="tabular-nums text-muted-foreground/70">
            {tableList.length || ""}
          </span>
          <span className="h-px flex-1 bg-border" />
        </h2>
        <label className="flex h-7 items-center gap-1.5 rounded-md bg-surface/70 px-2 dark:bg-surface">
          <Search className="size-3.5 text-muted-foreground" />
          <span className="sr-only">Filter tables</span>
          <input
            value={tableFilter}
            onChange={(event) => setTableFilter(event.target.value)}
            placeholder="Filter tables"
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-accent-strong outline-none placeholder:text-muted-foreground"
          />
        </label>
        <ul className="flex max-h-[28rem] flex-col overflow-y-auto [scrollbar-width:thin]">
          {shownTables.map((table) => (
            <li key={`${table.schema}.${table.name}`}>
              <button
                type="button"
                title={`select * from ${qualified(table)} limit 50`}
                onClick={() => {
                  setSql(`select *\nfrom ${qualified(table)}\nlimit 50;`);
                  setResult(null);
                  setFailure(null);
                  editor.current?.focus();
                }}
                className="flex h-7 w-full items-center gap-2 rounded-sm px-1.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-surface hover:text-accent-strong"
              >
                <Table2 className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono">
                  {table.name}
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular-nums">
                  {formatCount(table.rowEstimate)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}

export default function QueryPage() {
  return (
    <Suspense>
      <QueryConsole />
    </Suspense>
  );
}
