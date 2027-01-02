import { z } from "zod";

import { cloudDateTimeSchema } from "./common";

/**
 * Long commands on Forge: `apps/host-jobs` serves this and the cloud API
 * (`/api/host-jobs`) relays it unchanged.
 */

/** A folder that jobs run in. It outlives them, so a job can go on from its files. */
export const hostWorkspaceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Use letters, digits, . _ or -");

export const hostJobIdSchema = z.string().regex(/^[a-f0-9]{32}$/);

/** Relative and inside the workspace. */
export const hostPathSchema = z
  .string()
  .min(1)
  .max(1_000)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !/[\0\n\r]/.test(path) &&
      !path.split("/").includes(".."),
    "Use a path inside the workspace",
  );

export const HOST_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  /** Forge went down under it, or its unit disappeared. */
  "interrupted",
] as const;
export const hostJobStatusSchema = z.enum(HOST_JOB_STATUSES);
export type HostJobStatus = z.infer<typeof hostJobStatusSchema>;

export function isHostJobActive(status: HostJobStatus): boolean {
  return status === "queued" || status === "running";
}

const labelSchema = z.string().trim().min(1).max(120);
const cpusSchema = z.number().int().min(1).max(64);
const memorySchema = z.number().int().min(1).max(512);
/** Against other jobs when the processor is busy; 100 is normal. */
const weightSchema = z.number().int().min(1).max(10_000);
const timeoutSchema = z
  .number()
  .int()
  .min(1)
  .max(14 * 24 * 60);

/**
 * What a log line that reports progress looks like: `layer {done}` or
 * `step {done}/{total}`. A plain template, since a pattern of the caller's own
 * could hang the daemon.
 */
export const hostJobProgressRuleSchema = z
  .object({
    template: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[^\0\n\r]*$/)
      .refine(
        (text) => text.split("{done}").length === 2,
        "Mark the count with {done}, once",
      )
      .refine(
        (text) => text.split("{total}").length <= 2,
        "Use {total} at most once",
      ),
    /** Needed unless the line says it. */
    total: z.number().positive().nullable().default(null),
  })
  .refine(
    (rule) => rule.total !== null || rule.template.includes("{total}"),
    "Give a total, or mark it with {total}",
  );
export type HostJobProgressRule = z.infer<typeof hostJobProgressRuleSchema>;

export const hostJobProgressSchema = z.object({
  done: z.number().nonnegative(),
  total: z.number().positive(),
  label: z.string().nullable(),
  at: cloudDateTimeSchema,
  /** From the pace since the first report; null until there are two. */
  etaAt: cloudDateTimeSchema.nullable(),
});
export type HostJobProgress = z.infer<typeof hostJobProgressSchema>;

export const hostJobUsageSchema = z.object({
  /** Cores in use over the last few seconds. */
  cpus: z.number().nonnegative(),
  cpuSeconds: z.number().nonnegative(),
  memoryBytes: z.number().int().nonnegative(),
  memoryPeakBytes: z.number().int().nonnegative(),
});
export type HostJobUsage = z.infer<typeof hostJobUsageSchema>;

export const hostJobSchema = z.object({
  id: hostJobIdSchema,
  workspaceId: hostWorkspaceIdSchema,
  /** A Bash script, run from the workspace's root. */
  command: z.string(),
  label: z.string().nullable(),
  status: hostJobStatusSchema,
  /** 1 is next; null unless queued. */
  position: z.number().int().positive().nullable(),
  /** Why the next job waits although the queue is not paused. */
  waitingFor: z.enum(["cpus", "memory", "disk", "clone"]).nullable(),
  cpus: z.number().int(),
  memoryGb: z.number().int(),
  weight: z.number().int(),
  timeoutMinutes: z.number().int(),
  /** Runs in a terminal of 120 by 32 and takes input. */
  interactive: z.boolean(),
  /** Queued again after a reboot of Forge: the command goes on by itself. */
  resume: z.boolean(),
  /** Times it was started; more than one only with `resume`. */
  attempts: z.number().int().nonnegative(),
  paused: z.boolean(),
  progressRule: hostJobProgressRuleSchema.nullable(),
  progress: hostJobProgressSchema.nullable(),
  /** The last reading stays after the job ends. */
  usage: hostJobUsageSchema.nullable(),
  createdAt: cloudDateTimeSchema,
  startedAt: cloudDateTimeSchema.nullable(),
  finishedAt: cloudDateTimeSchema.nullable(),
  exitCode: z.number().int().nullable(),
  error: z.string().nullable(),
  /** The job this one repeats. */
  retryOf: hostJobIdSchema.nullable(),
});
export type HostJob = z.infer<typeof hostJobSchema>;

/** Strict, or a misspelt limit would quietly leave the default. */
export const createHostJobInputSchema = z.strictObject({
  workspaceId: hostWorkspaceIdSchema,
  command: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .refine((text) => !text.includes("\0"), "No zero bytes"),
  label: labelSchema.optional(),
  cpus: cpusSchema.default(4),
  memoryGb: memorySchema.default(8),
  weight: weightSchema.default(100),
  timeoutMinutes: timeoutSchema.default(24 * 60),
  interactive: z.boolean().default(false),
  resume: z.boolean().default(false),
  progressRule: hostJobProgressRuleSchema.optional(),
  /** Ahead of everything queued. */
  front: z.boolean().default(false),
});
export type CreateHostJobInput = z.input<typeof createHostJobInputSchema>;

/** Limits of a running job change at once. */
export const updateHostJobInputSchema = z
  .strictObject({
    label: labelSchema.nullable(),
    cpus: cpusSchema,
    memoryGb: memorySchema,
    weight: weightSchema,
    timeoutMinutes: timeoutSchema,
    resume: z.boolean(),
    progressRule: hostJobProgressRuleSchema.nullable(),
  })
  .partial();
export type UpdateHostJobInput = z.input<typeof updateHostJobInputSchema>;

export const moveHostJobInputSchema = z.object({
  to: z.enum(["front", "up", "down", "back"]),
});
export type MoveHostJobInput = z.infer<typeof moveHostJobInputSchema>;

export const signalHostJobInputSchema = z.object({
  /** `interrupt` is Ctrl-C; a paused job keeps its memory. */
  signal: z.enum(["interrupt", "pause", "resume"]),
});
export type SignalHostJobInput = z.infer<typeof signalHostJobInputSchema>;

export const hostJobTerminalInputSchema = z.object({
  /** Characters as typed: Enter is `\r`, Ctrl-C is `\u0003`. */
  data: z.string().min(1).max(4_000),
});
export type HostJobTerminalInput = z.infer<typeof hostJobTerminalInputSchema>;

/** What Cloudflare lets through to the cloud API; `forge-job` has no limit. */
export const HOST_JOB_MAX_UPLOAD_BYTES = 100 * 1024 ** 2;

/** Interactive jobs run at this size. */
export const HOST_JOB_TERMINAL = { cols: 120, rows: 32 } as const;

export const hostJobListQuerySchema = z.object({
  workspaceId: hostWorkspaceIdSchema.optional(),
  status: hostJobStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().nonnegative().default(0),
});
export type HostJobListQuery = z.input<typeof hostJobListQuerySchema>;

/** Running, then queued in order, then the rest with the newest first. */
export const hostJobListSchema = z.object({
  jobs: z.array(hostJobSchema),
  total: z.number().int().nonnegative(),
});
export type HostJobList = z.infer<typeof hostJobListSchema>;

/** `GET jobs/:id/log?after=&wait=1`. Without `after` it starts near the end. */
export const hostJobLogPageSchema = z.object({
  /** Byte offset to ask for next. */
  cursor: z.number().int().nonnegative(),
  data: z.string(),
  /** Older output was left out. */
  truncated: z.boolean(),
  /** The job has ended and this is all of it. */
  done: z.boolean(),
});
export type HostJobLogPage = z.infer<typeof hostJobLogPageSchema>;

export const hostWorkspaceSchema = z.object({
  id: hostWorkspaceIdSchema,
  createdAt: cloudDateTimeSchema,
  activeJobs: z.number().int().nonnegative(),
  lastJob: hostJobSchema.nullable(),
});
export type HostWorkspace = z.infer<typeof hostWorkspaceSchema>;

export const hostWorkspaceListSchema = z.object({
  workspaces: z.array(hostWorkspaceSchema),
});
export type HostWorkspaceList = z.infer<typeof hostWorkspaceListSchema>;

export const createHostWorkspaceInputSchema = z.object({
  id: hostWorkspaceIdSchema,
  /** Public, over HTTPS. Cloned by the workspace's first job. */
  repository: z
    .string()
    .max(500)
    // No @, which is where credentials would stand.
    .regex(/^https:\/\/[^\s'"\\@]+$/, "Use a public https URL")
    .refine((url) => URL.canParse(url), "Not a valid URL")
    .optional(),
});
export type CreateHostWorkspaceInput = z.infer<
  typeof createHostWorkspaceInputSchema
>;

export const hostWorkspaceCreatedSchema = z.object({
  workspace: hostWorkspaceSchema,
  cloneJob: hostJobSchema.nullable(),
});
export type HostWorkspaceCreated = z.infer<typeof hostWorkspaceCreatedSchema>;

export const hostFileEntrySchema = z.object({
  name: z.string(),
  kind: z.enum(["file", "directory", "link", "other"]),
  /** Null unless a file. */
  bytes: z.number().int().nonnegative().nullable(),
  modifiedAt: cloudDateTimeSchema,
});
export type HostFileEntry = z.infer<typeof hostFileEntrySchema>;

/** `GET workspaces/:id/files?path=`: one directory, directories first. */
export const hostDirectorySchema = z.object({
  /** Empty for the workspace's root. */
  path: z.string(),
  entries: z.array(hostFileEntrySchema),
  truncated: z.boolean(),
});
export type HostDirectory = z.infer<typeof hostDirectorySchema>;

/** `GET workspaces/:id/text?path=`: the end of a text file. */
export const hostTextFileSchema = z.object({
  path: z.string(),
  data: z.string(),
  bytes: z.number().int().nonnegative(),
  modifiedAt: cloudDateTimeSchema,
  /** `data` leaves out the start. */
  truncated: z.boolean(),
});
export type HostTextFile = z.infer<typeof hostTextFileSchema>;

export const updateHostJobQueueInputSchema = z.object({
  /** Running jobs carry on. */
  paused: z.boolean(),
});
export type UpdateHostJobQueueInput = z.infer<
  typeof updateHostJobQueueInputSchema
>;

export const hostJobsOverviewSchema = z.object({
  version: z.string(),
  paused: z.boolean(),
  running: z.number().int().nonnegative(),
  queued: z.number().int().nonnegative(),
  /** What all jobs together may ask for, and what the running ones did. */
  cpus: z.object({ total: z.number(), reserved: z.number() }),
  memoryGb: z.object({ total: z.number(), reserved: z.number() }),
  /** Of the whole host; null where it cannot be read. */
  hostMemoryAvailableBytes: z.number().int().nonnegative().nullable(),
  disk: z.object({
    freeBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
  }),
});
export type HostJobsOverview = z.infer<typeof hostJobsOverviewSchema>;

/** What the daemon posts to the cloud API when a job ends. */
export const hostJobFinishedEventSchema = z.object({ job: hostJobSchema });
export type HostJobFinishedEvent = z.infer<typeof hostJobFinishedEventSchema>;

export const hostJobsErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
export type HostJobsError = z.infer<typeof hostJobsErrorSchema>;
