import type {
  ActivityFacets,
  ContainerSnapshot,
  ForgeHardwareOverview,
  ForgeHealthSnapshotRead,
  ForgeNetworkOverview,
  ForgeOverview,
  HostDirectory,
  HostJob,
  HostJobList,
  HostJobsOverview,
  HostTextFile,
  HostWorkspaceList,
  LargestFile,
  MetricsResponse,
  MongoCollection,
  MongoDatabase,
  ObservabilityAlertsResult,
  ObservabilityInstantResult,
  ObservabilityNamesResult,
  ObservabilityRangeResult,
  ObservabilityRulesResult,
  ObservabilitySilencesResult,
  ObservabilityTargetsResult,
  OpsHealth,
  OpsOverview,
  PgDatabase,
  PgTable,
  PgTableDetail,
  S3BucketUsage,
  SafeActivityEntry,
  SafeScheduledTask,
  SafeTaskRun,
  StorageStats,
  StorageTypeBreakdown,
  TerminalSession,
  TieringSettings,
  UserStorageStat,
  VivadoOverview,
  VivadoProject,
} from "@repo/schemas/cloud";
import { activityQueryFromKey } from "./activity";
import { api, type Paginated } from "./api";
import { hostJobs } from "./host-jobs";
import { JOB_PAGE, mergeJobPages } from "./job-list";
import {
  formatStep,
  metricRange,
  rangeSeconds,
  stepFor,
} from "./observability";
import { createQuery } from "./query";
import { vivadoClient } from "./vivado";

/** Every single-answer read is keyed `ALL`. */
export const ALL = "ALL";

export const agentQuery = createQuery<ForgeOverview>(() => api.host.agent());
export const hardwareQuery = createQuery<ForgeHardwareOverview>(() =>
  api.host.hardware(),
);
export const networkQuery = createQuery<ForgeNetworkOverview>(() =>
  api.host.network(),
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

export const vivadoOverviewQuery = createQuery<VivadoOverview>(() =>
  vivadoClient.get("overview"),
);
export const vivadoProjectsQuery = createQuery<{ projects: VivadoProject[] }>(
  () => vivadoClient.get("projects"),
);

export const jobsOverviewQuery = createQuery<HostJobsOverview>(() =>
  hostJobs.overview(),
);

export function jobsKey(pages = 1, workspaceId = ""): string {
  return `${pages}\u0000${workspaceId}`;
}

/** Key: `jobsKey`. The first pages as one list, all of it read again each time. */
export const jobsQuery = createQuery<HostJobList>(async (key) => {
  const [pages = "1", workspaceId = ""] = key.split("\u0000");
  const read: HostJobList[] = [];
  for (let page = 0; page < Number(pages); page += 1) {
    const answer = await hostJobs.jobs({
      workspaceId: workspaceId || undefined,
      limit: JOB_PAGE,
      offset: page * JOB_PAGE,
    });
    read.push(answer);
    if ((page + 1) * JOB_PAGE >= answer.total) break;
  }
  return mergeJobPages(read);
});
/** Key: the job id. */
export const jobQuery = createQuery<HostJob>((id) => hostJobs.job(id));
export const workspacesQuery = createQuery<HostWorkspaceList>(() =>
  hostJobs.workspaces(),
);

export function workspacePathKey(workspaceId: string, path: string): string {
  return `${workspaceId}\u0000${path}`;
}

/** Key: `workspacePathKey`. One directory. */
export const directoryQuery = createQuery<HostDirectory>((key) => {
  const [workspaceId = "", path = ""] = key.split("\u0000");
  return hostJobs.directory(workspaceId, path);
});
/** Key: `workspacePathKey`. The end of a text file. */
export const textFileQuery = createQuery<HostTextFile>((key) => {
  const [workspaceId = "", path = ""] = key.split("\u0000");
  return hostJobs.text(workspaceId, path);
});

/** After a write to any job, its queue or a workspace. */
export function invalidateJobs(): void {
  jobsOverviewQuery.invalidate();
  jobsQuery.invalidate();
  workspacesQuery.invalidate();
}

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

/** An activity page with the filters it was fetched under, `from` included. */
export type ActivityResult = Paginated<SafeActivityEntry> & {
  filters: ReturnType<typeof activityQueryFromKey>;
};

/** Key: a serialized activity query (`URLSearchParams` of it). */
export const activityQuery = createQuery<ActivityResult>(async (key) => {
  const filters = activityQueryFromKey(key);
  return { ...(await api.activity.list(filters)), filters };
});
/** Key: the facet window in days. */
export const activityFacetsQuery = createQuery<ActivityFacets>((days) =>
  api.activity.facets(Number(days) || 7),
);

export const terminalSessionsQuery = createQuery<TerminalSession[]>(() =>
  api.terminal.sessions(),
);

export const alertsQuery = createQuery<ObservabilityAlertsResult>(() =>
  api.observability.alerts(),
);
export const silencesQuery = createQuery<ObservabilitySilencesResult>(() =>
  api.observability.silences(),
);
export const rulesQuery = createQuery<ObservabilityRulesResult>(() =>
  api.observability.rules(),
);
export const targetsQuery = createQuery<ObservabilityTargetsResult>(() =>
  api.observability.targets(),
);

/** Every metric name Prometheus knows. */
export const metricNamesQuery = createQuery<ObservabilityNamesResult>(() =>
  api.observability.labelValues("__name__"),
);
/** Key: a series selector, or `ALL` for every label name. */
export const promLabelsQuery = createQuery<ObservabilityNamesResult>((match) =>
  api.observability.labels(match === ALL ? undefined : match),
);

export function labelValuesKey(name: string, match: string | null): string {
  return `${name}\u0000${match ?? ""}`;
}

/** Key: `labelValuesKey`. */
export const promLabelValuesQuery = createQuery<ObservabilityNamesResult>(
  (key) => {
    const [name = "", match = ""] = key.split("\u0000");
    return api.observability.labelValues(name, match || undefined);
  },
);

export function rangeQueryKey(query: string, range: string): string {
  return `${range}\u0000${query}`;
}

/** Key: `rangeQueryKey`. The window ends at fetch time, so a refresh slides it. */
export const metricRangeQuery = createQuery<ObservabilityRangeResult>((key) => {
  const split = key.indexOf("\u0000");
  const range = metricRange(key.slice(0, split));
  const query = key.slice(split + 1);
  const seconds = rangeSeconds(range);
  const end = Date.now() / 1_000;
  return api.observability.queryRange({
    query,
    start: (end - seconds).toFixed(3),
    end: end.toFixed(3),
    step: formatStep(stepFor(seconds)),
  });
});

/** Key: the query. */
export const metricInstantQuery = createQuery<ObservabilityInstantResult>(
  (query) => api.observability.query(query),
);

const LOG_LABEL_WINDOW_S = 86_400;

/** Label names Loki saw in the last day. */
export const logLabelsQuery = createQuery<ObservabilityNamesResult>(() =>
  api.observability.logLabels(
    (Date.now() / 1_000 - LOG_LABEL_WINDOW_S).toFixed(0),
  ),
);
/** Key: `labelValuesKey` with the stream selector as the match. */
export const logLabelValuesQuery = createQuery<ObservabilityNamesResult>(
  (key) => {
    const [name = "", query = ""] = key.split("\u0000");
    return api.observability.logLabelValues(name, {
      query: query || undefined,
      start: (Date.now() / 1_000 - LOG_LABEL_WINDOW_S).toFixed(0),
    });
  },
);
