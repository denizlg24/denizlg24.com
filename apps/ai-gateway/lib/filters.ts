import { parseSort, type SortState } from "@repo/console/sort";
import {
  ENDPOINTS,
  type Endpoint,
  TRACE_SOURCES,
  TRACE_STATUSES,
  type TraceSource,
  type TraceStatus,
} from "@repo/llm-core/contract";
import { parseRange, RANGE_MS, type RangeKey } from "./range";

export const TRACE_SORTS = [
  "started",
  "duration",
  "ttft",
  "input",
  "output",
  "cost",
] as const;
export type TraceSort = (typeof TRACE_SORTS)[number];
export const DEFAULT_TRACE_SORT: SortState<TraceSort> = {
  key: "started",
  desc: true,
};
export const DEFAULT_TRACE_RANGE: RangeKey = "7d";

export interface TraceFilter {
  q: string;
  /** Key ids, or the name of a key that no longer exists. */
  keys: string[];
  models: string[];
  statuses: TraceStatus[];
  endpoints: Endpoint[];
  sources: TraceSource[];
  tags: string[];
  errors: string[];
  tools: string[];
  session: string;
  user: string;
  prompt: string;
  promptVersion: number | null;
  run: string;
  range: RangeKey;
  /** A brushed window; it wins over `range`. Epoch milliseconds. */
  from: number | null;
  to: number | null;
}

export type SearchRecord = Record<string, string | string[] | undefined>;

export function toParams(record: SearchRecord): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    for (const entry of Array.isArray(value) ? value : [value])
      params.append(key, entry);
  }
  return params;
}

function among<T extends string>(
  values: readonly string[],
  allowed: readonly T[],
): T[] {
  return allowed.filter((value) => values.includes(value));
}

function integer(value: string | null): number | null {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseTraceFilter(
  params: URLSearchParams,
  range: RangeKey = DEFAULT_TRACE_RANGE,
): TraceFilter {
  const all = (key: string) => params.getAll(key).filter(Boolean).slice(0, 50);
  const one = (key: string) => (params.get(key) ?? "").trim().slice(0, 200);
  return {
    q: one("q"),
    keys: all("key"),
    models: all("model"),
    statuses: among(all("status"), TRACE_STATUSES),
    endpoints: among(all("endpoint"), ENDPOINTS),
    sources: among(all("source"), TRACE_SOURCES),
    tags: all("tag"),
    errors: all("error"),
    tools: all("tool"),
    session: one("session"),
    user: one("user"),
    prompt: one("prompt"),
    promptVersion: integer(params.get("version")) || null,
    run: one("run"),
    range: parseRange(params.get("range"), range),
    from: integer(params.get("from")),
    to: integer(params.get("to")),
  };
}

export function parseTraceSort(params: URLSearchParams): SortState<TraceSort> {
  return parseSort(params.get("sort") ?? "", TRACE_SORTS, DEFAULT_TRACE_SORT);
}

/** An export reads by start time whatever the list is sorted by; only its direction carries over. */
export function exportSort(params: URLSearchParams): SortState<TraceSort> {
  const sort = parseTraceSort(params);
  return sort.key === "started" ? sort : DEFAULT_TRACE_SORT;
}

export function filterWindow(
  filter: TraceFilter,
  now: number,
): { from: number; to: number } {
  if (filter.from !== null && filter.to !== null && filter.to > filter.from)
    return { from: filter.from, to: filter.to };
  return { from: now - RANGE_MS[filter.range], to: now };
}

const CURSOR_KEYS = ["after", "before"];

/** The filter part of a query string: what a trace link carries along. */
export function filterQuery(params: URLSearchParams): string {
  const next = new URLSearchParams(params);
  for (const key of CURSOR_KEYS) next.delete(key);
  const query = next.toString();
  return query ? `?${query}` : "";
}

export interface Cursor {
  /** The sort column's own text, so microseconds and doubles survive; null where it is empty. */
  value: string | null;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return `${cursor.value ?? ""}~${cursor.id}`;
}

export function decodeCursor(raw: string | null): Cursor | null {
  if (!raw) return null;
  const at = raw.indexOf("~");
  if (at < 0) return null;
  const value = raw.slice(0, at);
  const id = raw.slice(at + 1);
  if (!/^[0-9TZ:.eE+-]{0,40}$/.test(value) || !/^[\w-]{1,80}$/.test(id))
    return null;
  return { value: value || null, id };
}
