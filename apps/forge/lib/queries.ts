import type {
  ActivityFacets,
  AlertRule,
  ContainerSnapshot,
  ForgeHardwareOverview,
  ForgeHealthSnapshotRead,
  ForgeOverview,
  LargestFile,
  MetricCatalogEntry,
  MetricsResponse,
  MongoCollection,
  MongoDatabase,
  OpsHealth,
  OpsOverview,
  PgDatabase,
  PgTable,
  PgTableDetail,
  S3BucketUsage,
  SafeActivityEntry,
  SafeNotificationEvent,
  SafeScheduledTask,
  SafeTaskRun,
  StorageStats,
  StorageTypeBreakdown,
  TerminalSession,
  TieringSettings,
  UserStorageStat,
} from "@repo/schemas/cloud";
import { activityQueryFromKey } from "./activity";
import { api, type Paginated } from "./api";
import { createQuery } from "./query";

/** Every single-answer read is keyed `ALL`. */
export const ALL = "ALL";

export const agentQuery = createQuery<ForgeOverview>(() => api.host.agent());
export const hardwareQuery = createQuery<ForgeHardwareOverview>(() =>
  api.host.hardware(),
);
export const platformQuery = createQuery<OpsOverview>(() =>
  api.host.platform(),
);
export const checksQuery = createQuery<OpsHealth>(() => api.health.checks());
export const snapshotQuery = createQuery<ForgeHealthSnapshotRead>(() =>
  api.health.snapshot(),
);
export const platformContainersQuery = createQuery<ContainerSnapshot[]>(() =>
  api.containers.platform(),
);

export const pgDatabasesQuery = createQuery<PgDatabase[]>(() =>
  api.postgres.databases(),
);
/** Key: the database. Tables in `public`. */
export const pgTablesQuery = createQuery<PgTable[]>((database) =>
  api.postgres.tables(database),
);

export function tableKey(database: string, table: string): string {
  return `${database}\u0000${table}`;
}

/** Key: `tableKey`. */
export const pgTableQuery = createQuery<PgTableDetail>((key) => {
  const [database = "", table = ""] = key.split("\u0000");
  return api.postgres.table(database, table);
});

export const mongoDatabasesQuery = createQuery<MongoDatabase[]>(() =>
  api.mongo.databases(),
);
/** Key: the database. */
export const mongoCollectionsQuery = createQuery<MongoCollection[]>(
  (database) => api.mongo.collections(database),
);

export const storageStatsQuery = createQuery<StorageStats>(() =>
  api.storage.stats(),
);
export const storageTypesQuery = createQuery<StorageTypeBreakdown[]>(() =>
  api.storage.byType(),
);
export const storageUsersQuery = createQuery<UserStorageStat[]>(() =>
  api.storage.byUser(),
);
export const largestFilesQuery = createQuery<LargestFile[]>(() =>
  api.storage.largestFiles(),
);
export const bucketsQuery = createQuery<S3BucketUsage[]>(() =>
  api.storage.buckets(),
);
export const tieringQuery = createQuery<TieringSettings>(() =>
  api.storage.tiering(),
);

/** Background refresh cadence for live host pages. */
export const LIVE_MS = 10_000;
export const SLOW_MS = 60_000;

export const HOST_SERIES = {
  cpu: "forge-host:cpu.usage_percent",
  memory: "forge-host:memory.usage_percent",
  load: "forge-host:load.1",
} as const;

/** Key: hours of history. CPU, memory and load, one point every few minutes. */
export const hostHistoryQuery = createQuery<MetricsResponse>((hours) => {
  const to = new Date();
  const span = Math.max(1, Number(hours) || 6);
  return api.host.history({
    series: Object.values(HOST_SERIES),
    from: new Date(to.getTime() - span * 3_600_000).toISOString(),
    to: to.toISOString(),
    step: Math.max(60, Math.round((span * 3_600) / 120)),
  });
});

export const tasksQuery = createQuery<{
  tasks: SafeScheduledTask[];
  latestRuns: SafeTaskRun[];
}>(() => api.tasks.list());
/** Key: the task id. */
export const taskQuery = createQuery<SafeScheduledTask>((id) =>
  api.tasks.get(id),
);

export const RUNS_PAGE_SIZE = 20;

export function runsKey(taskId: string, page: number): string {
  return `${taskId}\u0000${page}`;
}

/** Key: `runsKey`. One page of a task's runs, newest first. */
export const taskRunsQuery = createQuery<Paginated<SafeTaskRun>>((key) => {
  const [taskId = "", page = "1"] = key.split("\u0000");
  return api.tasks.runs(taskId, {
    page: Number(page),
    limit: RUNS_PAGE_SIZE,
  });
});

/** Key: a serialized activity query (`URLSearchParams` of it). */
export const activityQuery = createQuery<Paginated<SafeActivityEntry>>((key) =>
  api.activity.list(activityQueryFromKey(key)),
);
/** Key: the facet window in days. */
export const activityFacetsQuery = createQuery<ActivityFacets>((days) =>
  api.activity.facets(Number(days) || 7),
);

export const alertRulesQuery = createQuery<AlertRule[]>(() =>
  api.alerts.rules(),
);
export const metricCatalogQuery = createQuery<MetricCatalogEntry[]>(() =>
  api.alerts.catalog(),
);
export const notificationsQuery = createQuery<SafeNotificationEvent[]>(() =>
  api.alerts.notifications(200),
);

export const terminalSessionsQuery = createQuery<TerminalSession[]>(() =>
  api.terminal.sessions(),
);
