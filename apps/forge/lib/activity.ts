import {
  ACTIVITY_ACTOR_TYPES,
  ACTIVITY_CATEGORIES,
  ACTIVITY_METHODS,
  ACTIVITY_SEVERITIES,
  type ActivityActorType,
  type ActivityQuery,
  type ActivitySeverity,
  type ActivityStatusClass,
  activityStatusClassSchema,
} from "@repo/schemas/cloud";

export const ACTIVITY_PAGE_SIZE = 50;

export const ACTIVITY_RANGES = [
  { value: "1h", label: "1h", hours: 1 },
  { value: "24h", label: "24h", hours: 24 },
  { value: "7d", label: "7d", hours: 168 },
  { value: "30d", label: "30d", hours: 720 },
  { value: "90d", label: "90d", hours: 2_160 },
] as const;
export type ActivityRange = (typeof ACTIVITY_RANGES)[number]["value"];
export const DEFAULT_ACTIVITY_RANGE: ActivityRange = "24h";

export function activityRange(raw: string): ActivityRange {
  return (
    ACTIVITY_RANGES.find((range) => range.value === raw)?.value ??
    DEFAULT_ACTIVITY_RANGE
  );
}

function rangeHours(range: ActivityRange): number {
  return ACTIVITY_RANGES.find((entry) => entry.value === range)?.hours ?? 24;
}

/** The facet endpoint's window (1–90 days) covering a range. */
export function facetDays(range: ActivityRange): number {
  return Math.min(90, Math.max(1, Math.ceil(rangeHours(range) / 24)));
}

export const ACTOR_TYPE_LABELS: Record<ActivityActorType, string> = {
  user: "User",
  api_key: "API key",
  s3_credential: "S3 credential",
  share: "Share link",
  system: "System",
  anonymous: "Anonymous",
};

export const STATUS_CLASS_LABELS: Record<ActivityStatusClass, string> = {
  success: "2xx/3xx",
  client_error: "4xx",
  server_error: "5xx",
};

export const SEVERITY_TONE: Record<
  ActivitySeverity,
  "muted" | "warning" | "critical"
> = {
  info: "muted",
  warn: "warning",
  error: "critical",
};

/** Which bucket an HTTP status falls in; null without one. */
export function statusClassOf(code: number | null): ActivityStatusClass | null {
  if (code === null) return null;
  if (code >= 500) return "server_error";
  if (code >= 400) return "client_error";
  return "success";
}

/** The URL parameters the activity page reads, as the filter bar writes them. */
export interface UrlReader {
  get: (key: string) => string;
  getAll: (key: string) => string[];
}

const LIST_FILTERS = [
  ["category", ACTIVITY_CATEGORIES],
  ["severity", ACTIVITY_SEVERITIES],
  ["actorType", ACTIVITY_ACTOR_TYPES],
  ["method", ACTIVITY_METHODS],
] as const;

const TEXT_FILTERS = ["q", "actorId", "action", "pathPrefix", "ip"] as const;
/** The activity query schema's own caps, so a long filter never earns a 400. */
const TEXT_LIMITS: Record<(typeof TEXT_FILTERS)[number], number> = {
  q: 255,
  actorId: 255,
  action: 128,
  pathPrefix: 512,
  ip: 64,
};

/** A page number from untrusted text: a safe integer of at least 1. */
export function activityPage(raw: string | number): number {
  const page = Math.floor(Number(raw));
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

/**
 * The page's URL state reduced to a canonical key: known filters only, list
 * values deduplicated and sorted, text trimmed and capped at the API's limits, the range
 * defaulted and the page appended. Two URLs that ask for the same rows give
 * the same key whatever their parameter order.
 */
export function activityKey(url: UrlReader, page: number): string {
  const params = new URLSearchParams();
  for (const [name, allowed] of LIST_FILTERS) {
    const values = [...new Set(url.getAll(name))]
      .filter((value) => allowed.some((option) => option === value))
      .sort();
    for (const value of values) params.append(name, value);
  }
  const status = activityStatusClassSchema.safeParse(url.get("status"));
  if (status.success) params.set("statusClass", status.data);
  for (const name of TEXT_FILTERS) {
    const value = url.get(name).trim().slice(0, TEXT_LIMITS[name]);
    if (value) params.set(name, value);
  }
  params.set("range", activityRange(url.get("range")));
  params.set("page", String(activityPage(page)));
  return params.toString();
}

/**
 * A key back to the API query. `from` is resolved against `now` here, at
 * fetch time, so a key stays stable while every refetch slides the window.
 */
export function activityQueryFromKey(
  key: string,
  now: number = Date.now(),
): Partial<ActivityQuery> {
  const params = new URLSearchParams(key);
  const pick = <T extends string>(name: string, allowed: readonly T[]): T[] =>
    params
      .getAll(name)
      .flatMap((value) => allowed.filter((option) => option === value));
  const list = <T>(values: T[]) => (values.length > 0 ? values : undefined);
  const text = (name: string) => params.get(name) || undefined;
  const status = activityStatusClassSchema.safeParse(params.get("statusClass"));
  const range = activityRange(params.get("range") ?? "");
  return {
    page: activityPage(params.get("page") ?? ""),
    limit: ACTIVITY_PAGE_SIZE,
    category: list(pick("category", ACTIVITY_CATEGORIES)),
    severity: list(pick("severity", ACTIVITY_SEVERITIES)),
    actorType: list(pick("actorType", ACTIVITY_ACTOR_TYPES)),
    method: list(pick("method", ACTIVITY_METHODS)),
    statusClass: status.success ? status.data : undefined,
    q: text("q"),
    actorId: text("actorId"),
    action: text("action"),
    pathPrefix: text("pathPrefix"),
    ip: text("ip"),
    from: new Date(now - rangeHours(range) * 3_600_000).toISOString(),
  };
}
