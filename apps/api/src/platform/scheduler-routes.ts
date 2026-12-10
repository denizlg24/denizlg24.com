import {
  type AuthVariables,
  ConflictError,
  type Database,
  ForbiddenError,
  ValidationError,
} from "@repo/cloud-core";
import {
  compareSchedulerDrift,
  type ExecJobDeps,
  execJobRun,
  jobExternalId,
  listLiveJobs,
  type PicronClient,
  PicronError,
  PicronUnavailableError,
  parseJobProperties,
  type ResolveJobDeps,
  requireJobRow,
  resolveJobRun,
  SchedulerTargetUnavailableError,
  toRunView,
} from "@repo/cloud-core/platform";
import {
  type ParsedResourceId,
  parseResourceId,
  SCHEDULER_INTERNAL_PREFIX,
  SCHEDULER_JOB_TYPE,
  type SchedulerRunList,
  schedulerJobParamsSchema,
  schedulerResolveRequestSchema,
  schedulerRunsQuerySchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

import { jsonBody, parsedIdOrThrow } from "./http";

export interface SchedulerRouteOptions {
  db: Database;
  /** `SCHEDULER_OAUTH_CLIENT_ID`; null leaves the internal routes answering 503. */
  serviceClientId: string | null;
  resolve: ResolveJobDeps | null;
  exec: ExecJobDeps | null;
  /** Null when picron's credentials are not configured. */
  picron: PicronClient | null;
}

const JOB = "/resourceGroups/:group/providers/Deniz.Scheduler/jobs/:name";
const INTERNAL = `${SCHEDULER_INTERNAL_PREFIX}/jobs/:encodedId`;

function refusal(
  context: Context,
  status: 424 | 502 | 503 | 404,
  code: string,
  message: string,
) {
  return context.json({ error: { code, message } }, status);
}

function notConfigured(context: Context) {
  return refusal(
    context,
    503,
    "SCHEDULER_NOT_CONFIGURED",
    "This host has no scheduler configured",
  );
}

function jobIdOf(context: Context): ParsedResourceId {
  const { group, name } = schedulerJobParamsSchema.parse(context.req.param());
  return parsedIdOrThrow(
    `/resourceGroups/${group}/providers/Deniz.Scheduler/jobs/${name}`,
  );
}

function encodedJobId(context: Context): ParsedResourceId {
  const raw = context.req.param("encodedId") ?? "";
  const decoded = raw.includes("%") ? decodeURIComponent(raw) : raw;
  const id = parseResourceId(decoded);
  if (!id || id.type !== SCHEDULER_JOB_TYPE) {
    throw new ValidationError("Not a job resource id", "INVALID_RESOURCE_ID");
  }
  return id;
}

function bearer(context: Context): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(
    context.req.header("authorization") ?? "",
  );
  return match?.[1] ?? null;
}

/** Picron failures as the HTTP answer a caller can act on. */
function picronFailure(context: Context, error: unknown) {
  if (error instanceof PicronUnavailableError) {
    return refusal(context, 502, "PICRON_UNAVAILABLE", error.message);
  }
  if (error instanceof PicronError) {
    return error.status === 404
      ? refusal(context, 404, "JOB_NOT_IN_PICRON", "Picron has no such job")
      : refusal(context, 502, "PICRON_ERROR", error.message);
  }
  throw error;
}

/**
 * The scheduler's HTTP surface: run history and run-now under the job
 * resource, the drift report, and the two internal routes picron calls on
 * every fire. The exec route authenticates by its ticket and is exempted from
 * the session guard in `app.ts`; the resolve route is for one service client.
 */
export function schedulerRoutes(options: SchedulerRouteOptions) {
  const { db, picron } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  app.get("/scheduler/drift", async (context) => {
    if (!picron) return notConfigured(context);
    try {
      const [live, held] = await Promise.all([
        listLiveJobs(db),
        picron.listExternalJobs(),
      ]);
      return context.json(
        compareSchedulerDrift(
          live.map((job) => ({
            id: jobExternalId({
              group: job.groupName,
              type: SCHEDULER_JOB_TYPE,
              names: [job.row.name],
            }),
            properties: job.properties,
          })),
          held,
          new Date(),
        ),
      );
    } catch (error) {
      return picronFailure(context, error);
    }
  });

  app.get(`${JOB}/runs`, async (context) => {
    if (!picron) return notConfigured(context);
    const id = jobIdOf(context);
    const { limit } = schedulerRunsQuerySchema.parse(context.req.query());
    await requireJobRow(db, id);
    try {
      const runs = await picron.history(jobExternalId(id), limit);
      const body: SchedulerRunList = { value: runs.map(toRunView) };
      return context.json(body);
    } catch (error) {
      return picronFailure(context, error);
    }
  });

  app.post(`${JOB}/run`, async (context) => {
    if (!picron) return notConfigured(context);
    const id = jobIdOf(context);
    const row = await requireJobRow(db, id);
    if (!parseJobProperties(row).enabled) {
      throw new ConflictError("The job is disabled", "JOB_DISABLED");
    }
    try {
      const { started } = await picron.trigger(jobExternalId(id));
      return context.json({ started, triggeredAt: new Date().toISOString() });
    } catch (error) {
      return picronFailure(context, error);
    }
  });

  app.post(`${INTERNAL}/resolve`, async (context) => {
    const { serviceClientId, resolve } = options;
    if (!serviceClientId || !resolve) return notConfigured(context);
    if (context.get("machineClientId") !== serviceClientId) {
      throw new ForbiddenError(
        "Only the scheduler service client may resolve jobs",
        "SCHEDULER_CLIENT_REQUIRED",
      );
    }
    const id = encodedJobId(context);
    const request = schedulerResolveRequestSchema.parse(
      await jsonBody(context, true),
    );
    try {
      return context.json(await resolveJobRun(resolve, id, request));
    } catch (error) {
      if (error instanceof SchedulerTargetUnavailableError) {
        return refusal(context, 424, "target_unavailable", error.message);
      }
      throw error;
    }
  });

  app.post(`${INTERNAL}/exec`, async (context) => {
    if (!options.exec) return notConfigured(context);
    const outcome = await execJobRun(
      options.exec,
      bearer(context),
      encodedJobId(context),
    );
    return context.json(outcome.body, outcome.status);
  });

  return app;
}

const EXEC_PATH = new RegExp(
  `^/platform/v1${SCHEDULER_INTERNAL_PREFIX}/jobs/[^/]+/exec$`,
);
const RESOLVE_PATH = new RegExp(
  `^/platform/v1${SCHEDULER_INTERNAL_PREFIX}/jobs/[^/]+/resolve$`,
);

/** The exec route authenticates by ticket, so the session guard must stand aside for it. */
export function isSchedulerExecPath(path: string): boolean {
  return EXEC_PATH.test(path);
}

export function isSchedulerResolvePath(path: string, method: string): boolean {
  return method === "POST" && RESOLVE_PATH.test(path);
}
