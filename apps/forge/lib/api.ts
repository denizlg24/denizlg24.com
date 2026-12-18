import {
  API_BASE_URL,
  type Paginated,
  rawRequest,
  requestData,
  requestDownload,
  requestPaginated,
  SLOW_TIMEOUT_MS,
} from "@repo/cloud-ui/api-client";
import { toApiError, toTransportError } from "@repo/cloud-ui/api-error";
import {
  type ActivityExportQuery,
  type ActivityFacets,
  type ActivityQuery,
  type AlertRule,
  type AlertRuleCreate,
  type AlertRuleUpdate,
  activityFacetsSchema,
  alertRuleListResponseSchema,
  alertRuleResponseSchema,
  type CompleteSignupInput,
  type CompleteSignupResult,
  type ContainerSnapshot,
  type CreateTaskInput,
  completeSignupResultSchema,
  containerSnapshotSchema,
  type ForgeHardwareOverview,
  type ForgeHealthSnapshotRead,
  type ForgeOverview,
  forgeHardwareOverviewSchema,
  forgeHealthSnapshotReadSchema,
  forgeOverviewSchema,
  type LargestFile,
  largestFileSchema,
  type MetricCatalogEntry,
  type MetricsResponse,
  type MongoCollection,
  type MongoDatabase,
  type MongoFindResult,
  metricCatalogResponseSchema,
  metricsResponseSchema,
  mongoCollectionSchema,
  mongoDatabaseSchema,
  mongoFindResultSchema,
  type NotificationTestResult,
  notificationTestResultSchema,
  type ObservabilityAlertsResult,
  type ObservabilityInstantResult,
  type ObservabilityLogsResult,
  type ObservabilityNamesResult,
  type ObservabilityRangeResult,
  type ObservabilityRulesResult,
  type ObservabilitySilence,
  type ObservabilitySilenceInput,
  type ObservabilitySilencesResult,
  type ObservabilityTargetsResult,
  type OpsHealth,
  type OpsOverview,
  observabilityAlertsResultSchema,
  observabilityInstantResultSchema,
  observabilityLogsResultSchema,
  observabilityNamesResultSchema,
  observabilityRangeResultSchema,
  observabilityRulesResultSchema,
  observabilitySilenceSchema,
  observabilitySilencesResultSchema,
  observabilityTargetsResultSchema,
  opsHealthSchema,
  opsOverviewSchema,
  type PgDatabase,
  type PgQueryResult,
  type PgTable,
  type PgTableDetail,
  paginationSchema,
  pgDatabaseSchema,
  pgQueryResultSchema,
  pgTableDetailSchema,
  pgTableSchema,
  type S3BucketUsage,
  type SafeActivityEntry,
  type SafeNotificationEvent,
  type SafeScheduledTask,
  type SafeTaskRun,
  type SafeUser,
  type StorageStats,
  type StorageTypeBreakdown,
  s3BucketUsageSchema,
  safeActivityEntrySchema,
  safeNotificationEventSchema,
  safeScheduledTaskSchema,
  safeTaskRunSchema,
  safeUserSchema,
  storageStatsSchema,
  storageTypeBreakdownSchema,
  type TerminalSession,
  type TieringConfigPatch,
  type TieringSettings,
  terminalSessionSchema,
  tieringSettingsSchema,
  type UpdateTaskInput,
  type UserStorageStat,
  userStorageStatSchema,
} from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  deploymentFeedItemSchema,
} from "@repo/schemas/platform";
import { z } from "zod";

export type { Paginated } from "@repo/cloud-ui/api-client";
export {
  ApiError,
  errorMessage,
  isApiError,
  isUnreachable,
} from "@repo/cloud-ui/api-error";

/**
 * Reads a server-sent event stream until it ends or `signal` aborts, handing
 * each `data` payload of a `log` event to `onLine`.
 */
export async function streamLog(
  route: string,
  onLine: (line: string) => void,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(new URL(route, API_BASE_URL), {
      credentials: "include",
      signal,
    });
  } catch (error) {
    throw toTransportError(error);
  }
  if (!response.ok) throw await toApiError(response);
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  while (true) {
    const { done, value } = await reader.read();
    pending += done
      ? decoder.decode()
      : decoder.decode(value, { stream: true });
    let boundary = pending.indexOf("\n\n");
    while (boundary >= 0) {
      const event = pending.slice(0, boundary);
      pending = pending.slice(boundary + 2);
      const lines = event.split("\n");
      const name = lines
        .find((line) => line.startsWith("event:"))
        ?.slice(6)
        .trim();
      const data = lines
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (name === "end") return;
      if (name === undefined || name === "log") onLine(data);
      boundary = pending.indexOf("\n\n");
    }
    if (done) return;
  }
}

const OBS = "/api/forge/observability";

const path = (...segments: string[]) =>
  segments.map((segment) => encodeURIComponent(segment)).join("/");

export type ActivityFilters = Omit<ActivityQuery, "page" | "limit">;

function activityFilterQuery(filters: Partial<ActivityFilters>) {
  return {
    category: filters.category,
    severity: filters.severity,
    actorType: filters.actorType,
    method: filters.method,
    statusClass: filters.statusClass,
    action: filters.action,
    actorId: filters.actorId,
    pathPrefix: filters.pathPrefix,
    ip: filters.ip,
    minDurationMs: filters.minDurationMs,
    from: filters.from,
    to: filters.to,
    q: filters.q,
  };
}

const successSchema = z.object({ success: z.boolean() });

const taskListSchema = z.object({
  data: z.object({
    tasks: z.array(safeScheduledTaskSchema),
    latestRuns: z.array(safeTaskRunSchema),
  }),
  pagination: paginationSchema,
});

const terminalTicketSchema = z.object({
  ticket: z.string(),
  sessionId: z.string(),
  expiresAt: z.string(),
});

/** The API's websocket origin for a path on it. */
export function apiWsUrl(route: string): string {
  const url = new URL(route, API_BASE_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export const api = {
  me: (): Promise<SafeUser> => requestData(safeUserSchema, "/api/me"),
  completeSignup: (input: CompleteSignupInput): Promise<CompleteSignupResult> =>
    requestData(completeSignupResultSchema, "/api/auth/complete-signup", {
      method: "POST",
      body: input,
    }),

  host: {
    /** The host agent's snapshot: host, app containers, images. */
    agent: (): Promise<ForgeOverview> =>
      requestData(forgeOverviewSchema, "/api/forge/overview"),
    /** The control plane's view: engines, connections, its own containers. */
    platform: (): Promise<OpsOverview> =>
      requestData(opsOverviewSchema, "/api/ops/overview"),
    hardware: (): Promise<ForgeHardwareOverview> =>
      requestData(forgeHardwareOverviewSchema, "/api/forge/hardware"),
    history: (query: {
      series: string[];
      from: string;
      to: string;
      step: number;
    }): Promise<MetricsResponse> =>
      requestData(metricsResponseSchema, "/api/forge/metrics", {
        query: { ...query, series: query.series.join(",") },
      }),
  },

  health: {
    checks: (): Promise<OpsHealth> =>
      requestData(opsHealthSchema, "/api/ops/health"),
    snapshot: (): Promise<ForgeHealthSnapshotRead> =>
      requestData(forgeHealthSnapshotReadSchema, "/api/ops/health/snapshot"),
  },

  containers: {
    platform: (): Promise<ContainerSnapshot[]> =>
      requestData(z.array(containerSnapshotSchema), "/api/ops/containers"),
    restartPlatform: (id: string): Promise<unknown> =>
      rawRequest(`/api/ops/containers/${path(id)}/restart`, {
        method: "POST",
      }),
    logs: (
      id: string,
      onLine: (line: string) => void,
      signal: AbortSignal,
    ): Promise<void> =>
      streamLog(`/api/forge/containers/${path(id)}/logs`, onLine, signal),
    restartDeployment: (deploymentId: string): Promise<unknown> =>
      rawRequest(`/api/forge/deployments/${path(deploymentId)}/restart`, {
        method: "POST",
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
  },

  postgres: {
    databases: (): Promise<PgDatabase[]> =>
      requestData(z.array(pgDatabaseSchema), "/api/db/postgres/databases"),
    tables: (database: string, schema = "public"): Promise<PgTable[]> =>
      requestData(
        z.array(pgTableSchema),
        `/api/db/postgres/databases/${path(database)}/tables`,
        { query: { schema } },
      ),
    table: (
      database: string,
      table: string,
      schema = "public",
    ): Promise<PgTableDetail> =>
      requestData(
        pgTableDetailSchema,
        `/api/db/postgres/databases/${path(database, "tables", table)}`,
        { query: { schema } },
      ),
    query: (database: string, sql: string): Promise<PgQueryResult> =>
      requestData(
        pgQueryResultSchema,
        `/api/db/postgres/databases/${path(database)}/query`,
        { method: "POST", body: { sql }, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },

  mongo: {
    databases: (): Promise<MongoDatabase[]> =>
      requestData(z.array(mongoDatabaseSchema), "/api/db/mongodb/databases"),
    collections: (database: string): Promise<MongoCollection[]> =>
      requestData(
        z.array(mongoCollectionSchema),
        `/api/db/mongodb/databases/${path(database)}/collections`,
      ),
    find: (
      database: string,
      collection: string,
      input: { filter?: string; sort?: string; limit: number; skip: number },
    ): Promise<MongoFindResult> =>
      requestData(
        mongoFindResultSchema,
        `/api/db/mongodb/databases/${path(database, "collections", collection)}/find`,
        { method: "POST", body: input, timeoutMs: SLOW_TIMEOUT_MS },
      ),
  },

  storage: {
    stats: (): Promise<StorageStats> =>
      requestData(storageStatsSchema, "/api/ops/storage/stats"),
    byType: (limit = 100): Promise<StorageTypeBreakdown[]> =>
      requestData(
        z.array(storageTypeBreakdownSchema),
        "/api/ops/storage/by-type",
        { query: { limit } },
      ),
    byUser: (): Promise<UserStorageStat[]> =>
      requestData(z.array(userStorageStatSchema), "/api/ops/storage/by-user"),
    largestFiles: (limit = 100): Promise<LargestFile[]> =>
      requestData(
        z.array(largestFileSchema),
        "/api/ops/storage/largest-files",
        { query: { limit } },
      ),
    buckets: (): Promise<S3BucketUsage[]> =>
      requestData(z.array(s3BucketUsageSchema), "/api/ops/storage/s3-usage"),
    tiering: (): Promise<TieringSettings> =>
      requestData(tieringSettingsSchema, "/api/ops/storage/tiering"),
    updateTiering: (patch: TieringConfigPatch): Promise<TieringSettings> =>
      requestData(tieringSettingsSchema, "/api/ops/storage/tiering", {
        method: "PATCH",
        body: patch,
      }),
  },

  tasks: {
    /** Every task (the API caps a page at 100) and each one's latest run. */
    list: async (): Promise<{
      tasks: SafeScheduledTask[];
      latestRuns: SafeTaskRun[];
    }> => {
      const first = taskListSchema.parse(
        await rawRequest("/api/ops/tasks", { query: { page: 1, limit: 100 } }),
      );
      const tasks = [...first.data.tasks];
      for (let page = 2; page <= first.pagination.totalPages; page++) {
        const next = taskListSchema.parse(
          await rawRequest("/api/ops/tasks", { query: { page, limit: 100 } }),
        );
        tasks.push(...next.data.tasks);
      }
      return { tasks, latestRuns: first.data.latestRuns };
    },
    get: (id: string): Promise<SafeScheduledTask> =>
      requestData(safeScheduledTaskSchema, `/api/ops/tasks/${path(id)}`),
    create: (input: CreateTaskInput): Promise<SafeScheduledTask> =>
      requestData(safeScheduledTaskSchema, "/api/ops/tasks", {
        method: "POST",
        body: input,
      }),
    update: (id: string, input: UpdateTaskInput): Promise<SafeScheduledTask> =>
      requestData(safeScheduledTaskSchema, `/api/ops/tasks/${path(id)}`, {
        method: "PATCH",
        body: input,
      }),
    remove: (id: string): Promise<{ success: boolean }> =>
      requestData(successSchema, `/api/ops/tasks/${path(id)}`, {
        method: "DELETE",
      }),
    run: (id: string): Promise<SafeTaskRun> =>
      requestData(safeTaskRunSchema, `/api/ops/tasks/${path(id)}/run`, {
        method: "POST",
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
    runs: (
      id: string,
      query: { page: number; limit: number },
    ): Promise<Paginated<SafeTaskRun>> =>
      requestPaginated(safeTaskRunSchema, `/api/ops/tasks/${path(id)}/runs`, {
        query,
      }),
  },

  activity: {
    list: (
      query: Partial<ActivityQuery>,
    ): Promise<Paginated<SafeActivityEntry>> =>
      requestPaginated(safeActivityEntrySchema, "/api/ops/activity", {
        query: {
          page: query.page,
          limit: query.limit,
          ...activityFilterQuery(query),
        },
      }),
    facets: (days: number): Promise<ActivityFacets> =>
      requestData(activityFacetsSchema, "/api/ops/activity/facets", {
        query: { days },
      }),
    exportNdjson: (query: Partial<ActivityExportQuery>): Promise<void> =>
      requestDownload("/api/ops/activity/export", "activity.ndjson", {
        query: { limit: query.limit, ...activityFilterQuery(query) },
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
  },

  alerts: {
    rules: async (): Promise<AlertRule[]> =>
      (await requestData(alertRuleListResponseSchema, "/api/ops/alert-rules"))
        .rules,
    catalog: async (): Promise<MetricCatalogEntry[]> =>
      (
        await requestData(
          metricCatalogResponseSchema,
          "/api/ops/alert-rules/catalog",
        )
      ).series,
    create: async (input: AlertRuleCreate): Promise<AlertRule> =>
      (
        await requestData(alertRuleResponseSchema, "/api/ops/alert-rules", {
          method: "POST",
          body: input,
        })
      ).rule,
    update: async (id: string, input: AlertRuleUpdate): Promise<AlertRule> =>
      (
        await requestData(
          alertRuleResponseSchema,
          `/api/ops/alert-rules/${path(id)}`,
          { method: "PATCH", body: input },
        )
      ).rule,
    remove: (id: string): Promise<unknown> =>
      rawRequest(`/api/ops/alert-rules/${path(id)}`, { method: "DELETE" }),
    notifications: (limit = 50): Promise<SafeNotificationEvent[]> =>
      requestData(
        z.array(safeNotificationEventSchema),
        "/api/ops/notifications",
        { query: { limit } },
      ),
    testNotification: (): Promise<NotificationTestResult> =>
      requestData(notificationTestResultSchema, "/api/ops/notifications/test", {
        method: "POST",
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
  },

  terminal: {
    /** Without an id the API mints a new session; with one it reattaches. */
    ticket: (
      sessionId?: string,
    ): Promise<z.infer<typeof terminalTicketSchema>> =>
      requestData(terminalTicketSchema, "/api/ops/terminal", {
        method: "POST",
        body: sessionId ? { sessionId } : {},
      }),
    sessions: (): Promise<TerminalSession[]> =>
      requestData(z.array(terminalSessionSchema), "/api/ops/terminal/sessions"),
    kill: (id: string): Promise<{ success: boolean }> =>
      requestData(successSchema, `/api/ops/terminal/sessions/${path(id)}`, {
        method: "DELETE",
      }),
  },

  observability: {
    query: (
      query: string,
      time?: string,
    ): Promise<ObservabilityInstantResult> =>
      requestData(observabilityInstantResultSchema, `${OBS}/query`, {
        query: { query, time },
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
    queryRange: (input: {
      query: string;
      start: string;
      end: string;
      step: string;
    }): Promise<ObservabilityRangeResult> =>
      requestData(observabilityRangeResultSchema, `${OBS}/query_range`, {
        query: input,
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
    /** Label names; `match` narrows them to the series of one selector. */
    labels: (match?: string): Promise<ObservabilityNamesResult> =>
      requestData(observabilityNamesResultSchema, `${OBS}/labels`, {
        query: { "match[]": match },
      }),
    labelValues: (
      name: string,
      match?: string,
    ): Promise<ObservabilityNamesResult> =>
      requestData(
        observabilityNamesResultSchema,
        `${OBS}/label/${path(name)}/values`,
        { query: { "match[]": match } },
      ),
    logs: (input: {
      query: string;
      start?: string;
      end?: string;
      limit?: number;
      direction?: "backward" | "forward";
    }): Promise<ObservabilityLogsResult> =>
      requestData(observabilityLogsResultSchema, `${OBS}/logs`, {
        query: input,
        timeoutMs: SLOW_TIMEOUT_MS,
      }),
    logLabels: (start?: string): Promise<ObservabilityNamesResult> =>
      requestData(observabilityNamesResultSchema, `${OBS}/logs/labels`, {
        query: { start },
      }),
    logLabelValues: (
      name: string,
      input: { query?: string; start?: string } = {},
    ): Promise<ObservabilityNamesResult> =>
      requestData(
        observabilityNamesResultSchema,
        `${OBS}/logs/label/${path(name)}/values`,
        { query: input },
      ),
    alerts: (): Promise<ObservabilityAlertsResult> =>
      requestData(observabilityAlertsResultSchema, `${OBS}/alerts`),
    silences: (): Promise<ObservabilitySilencesResult> =>
      requestData(observabilitySilencesResultSchema, `${OBS}/silences`),
    createSilence: async (
      input: ObservabilitySilenceInput,
    ): Promise<ObservabilitySilence> =>
      (
        await requestData(
          z.object({ silence: observabilitySilenceSchema }),
          `${OBS}/silences`,
          { method: "POST", body: input },
        )
      ).silence,
    expireSilence: (id: string): Promise<unknown> =>
      rawRequest(`${OBS}/silences/${path(id)}`, { method: "DELETE" }),
    rules: (): Promise<ObservabilityRulesResult> =>
      requestData(observabilityRulesResultSchema, `${OBS}/rules`),
    targets: (): Promise<ObservabilityTargetsResult> =>
      requestData(observabilityTargetsResultSchema, `${OBS}/targets`),
  },

  /** A deployment's group and site, to send an old Forge link to Cloud. */
  deployment: async (id: string): Promise<DeploymentFeedItem> =>
    deploymentFeedItemSchema.parse(
      await rawRequest(`/platform/v1/deployments/${path(id)}`),
    ),
};
