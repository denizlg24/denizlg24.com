import { z } from "zod";
import { agentUIMessageSchema } from "./agent-chat";

const isoDateSchema = z.iso.datetime({ offset: true });
const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/, "Expected an id");

const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine(
    (timeZone) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone }).format();
        return true;
      } catch {
        return false;
      }
    },
    { message: "Invalid IANA time zone" },
  );

/** `owner/name`, as GitHub spells it. */
export const sprintRepoSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/,
    "Expected owner/name",
  );

/**
 * git's own ref rules, narrowed: no `..`, no leading `-` or `/`, no trailing
 * `/` or `.lock`, nothing git or a shell would read as syntax.
 */
export const gitBranchSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/, "Letters, digits, . _ / - only")
  .refine(
    (value) =>
      !value.startsWith("-") &&
      !value.startsWith("/") &&
      !value.endsWith("/") &&
      !value.endsWith(".") &&
      !value.endsWith(".lock") &&
      !value.includes("..") &&
      !value.includes("//") &&
      !value.includes("/."),
    { message: "Not a valid branch name" },
  );

// ── Run configuration ──────────────────────────────────────────────────────

export const runHarnessSchema = z.enum(["claude-code"]);
export type RunHarness = z.infer<typeof runHarnessSchema>;

export const RUN_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const runEffortSchema = z.enum(RUN_EFFORTS);
export type RunEffort = z.infer<typeof runEffortSchema>;

/**
 * `default` is left out on purpose: in `-p` mode nothing can answer a
 * permission prompt, so a run in that mode only stalls until its timeout.
 */
export const runPermissionModeSchema = z.enum([
  "bypassPermissions",
  "acceptEdits",
  "plan",
]);
export type RunPermissionMode = z.infer<typeof runPermissionModeSchema>;

/**
 * `subscription` is a Claude Code seat's OAuth token (`claude setup-token`);
 * `gateway` is the Vercel AI Gateway's Anthropic-compatible endpoint; `local`
 * is our own model through llms.denizlg24.com, which only incident fixes use.
 */
export const runCredentialSchema = z.enum(["subscription", "gateway", "local"]);
export type RunCredential = z.infer<typeof runCredentialSchema>;

export const ownerRunCredentialSchema = runCredentialSchema.exclude(["local"]);

export const RUN_TIMEOUT_MIN_MINUTES = 5;
export const RUN_TIMEOUT_MAX_MINUTES = 360;

export const runConfigSchema = z.object({
  harness: runHarnessSchema,
  /** A Claude Code model id or alias, e.g. `claude-opus-5-5` or `sonnet`. */
  model: z.string().trim().min(1).max(200),
  effort: runEffortSchema,
  permissionMode: runPermissionModeSchema,
  credential: runCredentialSchema,
  /** Appended to the slot's task. */
  instructions: z.string().max(20_000),
  timeoutMinutes: z
    .number()
    .int()
    .min(RUN_TIMEOUT_MIN_MINUTES)
    .max(RUN_TIMEOUT_MAX_MINUTES),
});
export type RunConfig = z.infer<typeof runConfigSchema>;

export const runConfigOverrideSchema = runConfigSchema.partial();
export type RunConfigOverride = z.infer<typeof runConfigOverrideSchema>;

/**
 * What Claude Code's `--model` accepts: an alias or a dashed `claude-*` id,
 * optionally with the `[1m]` context suffix. A Gateway id
 * (`anthropic/claude-opus-5.5`) or a shorthand like `opus-5.5` passes the CLI
 * and fails the first request with a 404, after the slot has been spent.
 * Enforced on input only: stored configs are read with the looser schema so
 * one old row cannot break the claim.
 */
export const runModelSchema = z
  .string()
  .trim()
  .max(200)
  .regex(
    /^(?:opus|sonnet|haiku|opusplan|default|claude-[a-z0-9]+(?:-[a-z0-9]+)*)(?:\[1m\])?$/,
    "Use a Claude Code alias (opus, sonnet, haiku) or a dashed model id such as claude-opus-5-5",
  );

export const runConfigInputSchema = runConfigOverrideSchema.extend({
  model: runModelSchema.optional(),
  credential: ownerRunCredentialSchema.optional(),
});
export type RunConfigInput = z.infer<typeof runConfigInputSchema>;

export const DEFAULT_RUN_CONFIG: RunConfig = {
  harness: "claude-code",
  model: "claude-opus-5-5",
  effort: "high",
  permissionMode: "bypassPermissions",
  credential: "subscription",
  instructions: "",
  timeoutMinutes: 90,
};

// ── Sprint ─────────────────────────────────────────────────────────────────

export const sprintStatusSchema = z.enum([
  "draft",
  "active",
  "completed",
  "cancelled",
]);
export type SprintStatus = z.infer<typeof sprintStatusSchema>;

/**
 * The release offer a sprint carries once its release slot passed CI. Merging
 * is the owner's; `sha` is what CI saw, so a later commit is never merged on
 * the strength of an earlier green run.
 */
export const sprintReleaseOfferSchema = z.object({
  runId: z.string(),
  sha: z.string().regex(/^[a-f0-9]{40}$/),
  readyAt: isoDateSchema,
  state: z.enum(["ready", "merging", "merged", "failed"]),
  mergedAt: isoDateSchema.optional(),
  mergeSha: z.string().optional(),
  error: z.string().max(2_000).optional(),
});
export type SprintReleaseOffer = z.infer<typeof sprintReleaseOfferSchema>;

/**
 * A sprint the status page queued for an escalated incident. Its presence is
 * what makes a sprint unmergeable from here and closed to further slots.
 */
export const sprintIncidentSchema = z.object({
  id: z.string().min(1).max(200),
  issueUrl: z.url(),
  issueNumber: z.number().int().positive(),
});
export type SprintIncident = z.infer<typeof sprintIncidentSchema>;

export const sprintSchema = z.object({
  id: z.string(),
  title: z.string().trim().min(1).max(200),
  goal: z.string().max(20_000),
  repo: sprintRepoSchema,
  baseBranch: gitBranchSchema,
  branch: gitBranchSchema,
  defaults: runConfigSchema,
  prNumber: z.number().int().positive().optional(),
  prUrl: z.url().optional(),
  prState: z.enum(["draft", "open", "merged", "closed"]).optional(),
  release: sprintReleaseOfferSchema.optional(),
  incident: sprintIncidentSchema.optional(),
  status: sprintStatusSchema,
  timeZone: timeZoneSchema,
  /** True once any run has pushed; the branch name is fixed from then on. */
  branchLocked: z.boolean(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type Sprint = z.infer<typeof sprintSchema>;

export const createSprintSchema = z.object({
  title: z.string().trim().min(1).max(200),
  goal: z.string().max(20_000).default(""),
  repo: sprintRepoSchema,
  baseBranch: gitBranchSchema.default("main"),
  /** Generated as `sprint/<slug>-<4 hex>` when absent. */
  branch: gitBranchSchema.optional(),
  defaults: runConfigInputSchema.default({}),
  timeZone: timeZoneSchema.default("UTC"),
});
export type CreateSprint = z.infer<typeof createSprintSchema>;
export type CreateSprintInput = z.input<typeof createSprintSchema>;

/** Built from undefaulted fields, so an omitted field is left as stored. */
export const updateSprintSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    goal: z.string().max(20_000),
    repo: sprintRepoSchema,
    baseBranch: gitBranchSchema,
    branch: gitBranchSchema,
    defaults: runConfigInputSchema,
    timeZone: timeZoneSchema,
  })
  .partial();
export type UpdateSprint = z.infer<typeof updateSprintSchema>;

// ── Slots ──────────────────────────────────────────────────────────────────

export const SPRINT_SLOT_KINDS = [
  "implement",
  "review",
  "fix-review",
  "release",
  "custom",
  "incident-fix",
] as const;
export const sprintSlotKindSchema = z.enum(SPRINT_SLOT_KINDS);
export type SprintSlotKind = z.infer<typeof sprintSlotKindSchema>;

/** The kinds a slot can be given by hand; only an escalation makes the rest. */
export const ownerSlotKindSchema = sprintSlotKindSchema.exclude([
  "incident-fix",
]);
export type OwnerSlotKind = z.infer<typeof ownerSlotKindSchema>;

export const sprintSlotStatusSchema = z.enum([
  "scheduled",
  "waiting",
  "queued",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);
export type SprintSlotStatus = z.infer<typeof sprintSlotStatusSchema>;

export const TERMINAL_SLOT_STATUSES: readonly SprintSlotStatus[] = [
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
];

export function isTerminalSlotStatus(status: SprintSlotStatus): boolean {
  return TERMINAL_SLOT_STATUSES.includes(status);
}

export const slotSkipReasonSchema = z.enum([
  "upstream-failed",
  "upstream-skipped",
  "upstream-cancelled",
  "upstream-timeout",
  "release-unapproved",
  "release-no-pr",
  "dependency-cycle",
]);
export type SlotSkipReason = z.infer<typeof slotSkipReasonSchema>;

export const DEFAULT_UPSTREAM_WAIT_MINUTES = 240;

export const slotUpstreamPolicySchema = z.object({
  waitMinutes: z
    .number()
    .int()
    .min(0)
    .max(7 * 24 * 60),
});

export const sprintSlotSchema = z.object({
  id: z.string(),
  sprintId: z.string(),
  at: isoDateSchema,
  kind: sprintSlotKindSchema,
  title: z.string().trim().min(1).max(200),
  task: z.string().max(40_000),
  config: runConfigOverrideSchema,
  dependsOn: z.array(z.string()).max(32),
  onUpstreamRunning: slotUpstreamPolicySchema,
  status: sprintSlotStatusSchema,
  skipReason: slotSkipReasonSchema.optional(),
  lastRunId: z.string().optional(),
  order: z.number(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type SprintSlot = z.infer<typeof sprintSlotSchema>;

export const createSprintSlotSchema = z.object({
  at: isoDateSchema,
  kind: ownerSlotKindSchema,
  title: z.string().trim().min(1).max(200),
  task: z.string().max(40_000).default(""),
  config: runConfigInputSchema.default({}),
  /** Absent means "the slot before this one in time". */
  dependsOn: z.array(objectIdSchema).max(32).optional(),
  onUpstreamRunning: slotUpstreamPolicySchema.default({
    waitMinutes: DEFAULT_UPSTREAM_WAIT_MINUTES,
  }),
});
export type CreateSprintSlot = z.infer<typeof createSprintSlotSchema>;
export type CreateSprintSlotInput = z.input<typeof createSprintSlotSchema>;

export const updateSprintSlotSchema = z
  .object({
    at: isoDateSchema,
    kind: ownerSlotKindSchema,
    title: z.string().trim().min(1).max(200),
    task: z.string().max(40_000),
    config: runConfigInputSchema,
    dependsOn: z.array(objectIdSchema).max(32),
    onUpstreamRunning: slotUpstreamPolicySchema,
  })
  .partial();
export type UpdateSprintSlot = z.infer<typeof updateSprintSlotSchema>;

// ── Run results ────────────────────────────────────────────────────────────

export const findingSeveritySchema = z.enum([
  "blocker",
  "major",
  "minor",
  "nit",
]);
export type FindingSeverity = z.infer<typeof findingSeveritySchema>;

export const findingSchema = z.object({
  id: z.string().trim().min(1).max(64),
  severity: findingSeveritySchema,
  file: z.string().max(1_000).optional(),
  line: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(300),
  detail: z.string().max(8_000),
});
export type Finding = z.infer<typeof findingSchema>;

const summarySchema = z.string().trim().min(1).max(8_000);

export const incidentFixOutcomeSchema = z.enum([
  "fixed",
  "could-not-reproduce",
  "no-fix",
]);
export type IncidentFixOutcome = z.infer<typeof incidentFixOutcomeSchema>;

export const incidentCheckSchema = z.object({
  command: z.string().trim().min(1).max(1_000),
  exitCode: z.number().int(),
  output: z.string().max(8_000),
});
export type IncidentCheck = z.infer<typeof incidentCheckSchema>;

/**
 * What the agent writes to `$SPRINT_OUT/result.json`. The runner validates it;
 * a missing or invalid file fails the run as `no-result` even on exit 0.
 */
export const runResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("implement"),
    summary: summarySchema,
    changedAreas: z.array(z.string().max(300)).max(100),
    testsRun: z.array(z.string().max(500)).max(100),
    notes: z.string().max(8_000).optional(),
  }),
  z.object({
    kind: z.literal("review"),
    summary: summarySchema,
    verdict: z.enum(["approve", "changes"]),
    findings: z.array(findingSchema).max(200),
  }),
  z.object({
    kind: z.literal("fix-review"),
    summary: summarySchema,
    addressed: z.array(z.string().max(64)).max(200),
    declined: z
      .array(
        z.object({ id: z.string().max(64), reason: z.string().max(2_000) }),
      )
      .max(200),
  }),
  z.object({
    kind: z.literal("release"),
    summary: summarySchema,
    version: z.string().max(100).optional(),
    steps: z.array(z.string().max(1_000)).max(100),
    ciRequired: z.boolean(),
  }),
  z.object({
    kind: z.literal("custom"),
    summary: summarySchema,
  }),
  z
    .object({
      kind: z.literal("incident-fix"),
      summary: summarySchema,
      outcome: incidentFixOutcomeSchema,
      failingCheck: z.string().trim().min(1).max(1_000),
      before: z.array(incidentCheckSchema).max(20),
      after: z.array(incidentCheckSchema).max(20),
      changedAreas: z.array(z.string().max(300)).max(100),
      notes: z.string().max(8_000).optional(),
    })
    .refine(
      (value) =>
        value.outcome !== "fixed" ||
        value.before.some(
          (failed) =>
            failed.exitCode !== 0 &&
            value.after.some(
              (passed) =>
                passed.exitCode === 0 && passed.command === failed.command,
            ),
        ),
      {
        path: ["after"],
        message:
          'outcome "fixed" needs one command that failed in `before` and passes in `after`; otherwise use "could-not-reproduce" or "no-fix"',
      },
    ),
]);
export type RunResult = z.infer<typeof runResultSchema>;

// ── Coding runs ────────────────────────────────────────────────────────────

export const codingRunStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type CodingRunStatus = z.infer<typeof codingRunStatusSchema>;

export function isLiveCodingRunStatus(status: CodingRunStatus): boolean {
  return status === "queued" || status === "running";
}

export const codingRunFailureCodeSchema = z.enum([
  "timeout",
  "runner-lost",
  "harness-error",
  "no-result",
  "push-rejected",
  "ci-failed",
  "admission-timeout",
  "workspace-error",
  "cancelled",
]);
export type CodingRunFailureCode = z.infer<typeof codingRunFailureCodeSchema>;

export const codingRunFailureSchema = z.object({
  code: codingRunFailureCodeSchema,
  message: z.string().max(8_000),
});
export type CodingRunFailure = z.infer<typeof codingRunFailureSchema>;

export const codingRunUsageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  costUsd: z.number().nonnegative(),
  /** The subscription's `total_cost_usd` is an estimate, not a charge. */
  notional: z.boolean(),
});
export type CodingRunUsage = z.infer<typeof codingRunUsageSchema>;

export const codingRunCiSchema = z.object({
  state: z.enum(["pending", "success", "failure"]),
  checkedAt: isoDateSchema,
  url: z.url().optional(),
  failing: z
    .array(z.object({ name: z.string().max(300), url: z.url().optional() }))
    .max(50)
    .optional(),
});
export type CodingRunCi = z.infer<typeof codingRunCiSchema>;

const shaSchema = z.string().regex(/^[a-f0-9]{40}$/, "Expected a commit sha");

export const codingRunSummarySchema = z.object({
  id: z.string(),
  sprintId: z.string(),
  slotId: z.string(),
  kind: sprintSlotKindSchema,
  status: codingRunStatusSchema,
  failure: codingRunFailureSchema.optional(),
  repo: sprintRepoSchema,
  branch: gitBranchSchema,
  baseSha: shaSchema.optional(),
  headSha: shaSchema.optional(),
  usage: codingRunUsageSchema.optional(),
  ci: codingRunCiSchema.optional(),
  prUrl: z.url().optional(),
  startedAt: isoDateSchema.optional(),
  completedAt: isoDateSchema.optional(),
  createdAt: isoDateSchema,
  updatedAt: isoDateSchema,
});
export type CodingRunSummary = z.infer<typeof codingRunSummarySchema>;

export const codingRunSchema = codingRunSummarySchema.extend({
  config: runConfigSchema,
  result: runResultSchema.optional(),
  cancelRequested: z.boolean(),
  messages: z.array(agentUIMessageSchema),
  workspacePath: z.string().optional(),
  runnerVersion: z.string().optional(),
  harnessVersion: z.string().optional(),
  /** The run ran under a TTY and its terminal output is kept. */
  terminal: z.boolean().optional(),
});
export type CodingRun = z.infer<typeof codingRunSchema>;

/** `GET /sprints/:id` — the sprint with everything its page draws. */
export const sprintDetailSchema = z.object({
  sprint: sprintSchema,
  slots: z.array(sprintSlotSchema),
  runs: z.array(codingRunSummarySchema),
});
export type SprintDetail = z.infer<typeof sprintDetailSchema>;

export const sprintListItemSchema = sprintSchema.extend({
  slotCount: z.number().int().nonnegative(),
  nextSlotAt: isoDateSchema.optional(),
  lastRunStatus: codingRunStatusSchema.optional(),
});
export type SprintListItem = z.infer<typeof sprintListItemSchema>;

/** `GET /sprints/slots?from&to` — what the calendar overlays. */
export const sprintCalendarSlotSchema = z.object({
  id: z.string(),
  sprintId: z.string(),
  sprintTitle: z.string(),
  at: isoDateSchema,
  kind: sprintSlotKindSchema,
  title: z.string(),
  status: sprintSlotStatusSchema,
});
export type SprintCalendarSlot = z.infer<typeof sprintCalendarSlotSchema>;

// ── Runner protocol ────────────────────────────────────────────────────────

export const RUNNER_CLAIM_INTERVAL_MS = 15_000;
export const RUNNER_HEARTBEAT_INTERVAL_MS = 30_000;
export const RUNNER_LEASE_MS = 3 * 60_000;
/** A due slot the runner could never admit fails after this long. */
export const RUNNER_ADMISSION_TIMEOUT_MS = 2 * 60 * 60_000;
/** Transcript bound per run, as for agent-task runs. */
export const CODING_RUN_MAX_PARTS = 2_000;
export const CODING_RUN_MAX_TOOL_OUTPUT_CHARS = 16_000;

// ── Incident fixes ─────────────────────────────────────────────────────────

/** The runner refuses to merge any pull request whose head is under this. */
export const INCIDENT_FIX_BRANCH_PREFIX = "incident-fix/";
/** About 20 tokens a second, and minutes per cold prompt. */
export const INCIDENT_FIX_TIMEOUT_MINUTES = 180;
/** It waits for an idle runner, so far longer than an owner's slot does. */
export const INCIDENT_FIX_ADMISSION_TIMEOUT_MS = 24 * 60 * 60_000;

export const GITHUB_ISSUE_URL =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100})\/issues\/([1-9]\d{0,9})$/;

/** `POST /sprints/incident-fixes`, from the status page's escalation. */
export const queueIncidentFixSchema = z.object({
  incidentId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  issueUrl: z.string().regex(GITHUB_ISSUE_URL, "Expected a GitHub issue URL"),
  /** The issue's body. Untrusted: it quotes logs and responses. */
  report: z.string().max(100_000),
});
export type QueueIncidentFix = z.infer<typeof queueIncidentFixSchema>;

export const incidentFixStateSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
]);
export type IncidentFixState = z.infer<typeof incidentFixStateSchema>;

export const incidentFixSchema = z.object({
  sprintId: z.string(),
  state: incidentFixStateSchema,
  runId: z.string().optional(),
  outcome: incidentFixOutcomeSchema.optional(),
  summary: z.string().optional(),
  prUrl: z.url().optional(),
  failure: codingRunFailureSchema.optional(),
});
export type IncidentFix = z.infer<typeof incidentFixSchema>;
export const incidentFixResponseSchema = z.object({ fix: incidentFixSchema });

export const runnerClaimRequestSchema = z.object({
  runnerId: z.string().trim().min(1).max(200),
  capacity: z.number().int().min(0).max(8),
  /** False when memory, disk or a Forge build says not now. */
  admissible: z.boolean(),
  /**
   * The credentials it holds. One that does not list `local` predates incident
   * fixes and could not even parse a claim that carries one.
   */
  credentials: z.array(runCredentialSchema).optional(),
});
export type RunnerClaimRequest = z.infer<typeof runnerClaimRequestSchema>;

/** Everything the runner needs to execute one run without asking again. */
export const claimedRunSchema = z.object({
  runId: z.string(),
  sprint: z.object({
    id: z.string(),
    title: z.string(),
    goal: z.string(),
    repo: sprintRepoSchema,
    baseBranch: gitBranchSchema,
    branch: gitBranchSchema,
    prNumber: z.number().int().positive().optional(),
    prUrl: z.url().optional(),
    incident: sprintIncidentSchema.optional(),
  }),
  slot: z.object({
    id: z.string(),
    kind: sprintSlotKindSchema,
    title: z.string(),
    task: z.string(),
  }),
  config: runConfigSchema,
  /** `SPRINT.md`, generated by web from the chain. */
  context: z.string(),
  /** The latest review in the chain, for a fix-review to answer. */
  findings: z.array(findingSchema).optional(),
});
export type ClaimedRun = z.infer<typeof claimedRunSchema>;

export const runnerMergeCommandSchema = z.object({
  type: z.literal("merge"),
  sprintId: z.string(),
  repo: sprintRepoSchema,
  prNumber: z.number().int().positive(),
  sha: shaSchema,
});
export type RunnerMergeCommand = z.infer<typeof runnerMergeCommandSchema>;

/** A sprint whose PR the runner should look at: merged on GitHub directly? */
export const runnerPrWatchSchema = z.object({
  sprintId: z.string(),
  repo: sprintRepoSchema,
  prNumber: z.number().int().positive(),
});
export type RunnerPrWatch = z.infer<typeof runnerPrWatchSchema>;

export const runnerClaimResponseSchema = z.object({
  runs: z.array(claimedRunSchema),
  commands: z.array(runnerMergeCommandSchema),
  prWatches: z.array(runnerPrWatchSchema),
});
export type RunnerClaimResponse = z.infer<typeof runnerClaimResponseSchema>;

export const runnerStartRequestSchema = z.object({
  baseSha: shaSchema,
  workspacePath: z.string().max(1_000),
  runnerVersion: z.string().max(100),
  harnessVersion: z.string().max(100).optional(),
});
export type RunnerStartRequest = z.infer<typeof runnerStartRequestSchema>;

export const runnerHeartbeatResponseSchema = z.object({
  cancelRequested: z.boolean(),
  /** False when web no longer holds the run as live: stop it. */
  live: z.boolean(),
});
export type RunnerHeartbeatResponse = z.infer<
  typeof runnerHeartbeatResponseSchema
>;

/**
 * A batch of transcript changes. Messages are upserted by id: a tool result
 * rewrites the step message that holds its call. Idempotent on `seq`.
 */
export const runnerEventsRequestSchema = z.object({
  seq: z.number().int().nonnegative(),
  messages: z.array(agentUIMessageSchema).max(200),
});
export type RunnerEventsRequest = z.infer<typeof runnerEventsRequestSchema>;

// ── Terminal relay ─────────────────────────────────────────────────────────
//
// A run is the interactive CLI under a container TTY. The runner posts what
// the TTY prints and pulls what the owner types; web keeps a bounded tail and
// is the only party either side talks to. Offsets count UTF-16 code units of
// the TTY's output since the container started.

/** The tail web keeps per run, as agent-canvas keeps per CLI. */
export const CODING_RUN_TERMINAL_MAX_CHARS = 2_000_000;
/** The most one terminal read returns. */
export const CODING_RUN_TERMINAL_PAGE_CHARS = 512_000;
/** How long a terminal read or the runner's input pull may wait for news. */
export const CODING_RUN_TERMINAL_WAIT_MS = 20_000;

export const runnerTerminalChunkSchema = z.object({
  offset: z.number().int().nonnegative(),
  data: z.string().min(1).max(CODING_RUN_TERMINAL_PAGE_CHARS),
});
export type RunnerTerminalChunk = z.infer<typeof runnerTerminalChunkSchema>;

/**
 * Output in order. A replay after a runner restart resends from offset 0;
 * web keeps only what lies past the end it already holds.
 */
export const runnerTerminalRequestSchema = z.object({
  chunks: z.array(runnerTerminalChunkSchema).min(1).max(64),
});
export type RunnerTerminalRequest = z.infer<typeof runnerTerminalRequestSchema>;

export const terminalInputEventSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("input"),
    data: z.string().min(1).max(16_000),
  }),
  z.object({
    kind: z.literal("resize"),
    cols: z.number().int().min(2).max(500),
    rows: z.number().int().min(2).max(200),
  }),
]);
export type TerminalInputEvent = z.infer<typeof terminalInputEventSchema>;

/** What the runner pulls: delivered once, in the order the owner sent it. */
export const runnerTerminalInputResponseSchema = z.object({
  events: z.array(terminalInputEventSchema),
  /** False once web no longer accepts input for the run. */
  live: z.boolean(),
});
export type RunnerTerminalInputResponse = z.infer<
  typeof runnerTerminalInputResponseSchema
>;

/** `GET /sprints/runs/:id/terminal?after=` — agent-canvas's read page. */
export const codingRunTerminalPageSchema = z.object({
  cursor: z.number().int().nonnegative(),
  /** `after` lay before the oldest output kept; `data` restarts there. */
  truncated: z.boolean(),
  data: z.string(),
  /** Input is accepted: the run is running. */
  live: z.boolean(),
});
export type CodingRunTerminalPage = z.infer<typeof codingRunTerminalPageSchema>;

export const runnerCompleteRequestSchema = z
  .object({
    status: z.enum(["succeeded", "failed", "cancelled"]),
    result: runResultSchema.optional(),
    failure: codingRunFailureSchema.optional(),
    headSha: shaSchema.optional(),
    usage: codingRunUsageSchema.optional(),
    ci: codingRunCiSchema.optional(),
    prNumber: z.number().int().positive().optional(),
    prUrl: z.url().optional(),
    /** The branch reached GitHub at least once. */
    pushed: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (value.status === "succeeded" && !value.result) {
      context.addIssue({
        code: "custom",
        path: ["result"],
        message: "A succeeded run carries its result",
      });
    }
    if (value.status === "failed" && !value.failure) {
      context.addIssue({
        code: "custom",
        path: ["failure"],
        message: "A failed run carries its failure",
      });
    }
  });
export type RunnerCompleteRequest = z.infer<typeof runnerCompleteRequestSchema>;
export type RunnerCompleteRequestInput = z.input<
  typeof runnerCompleteRequestSchema
>;

export const runnerMergeResultSchema = z.object({
  ok: z.boolean(),
  mergeSha: z.string().optional(),
  error: z.string().max(2_000).optional(),
});
export type RunnerMergeResult = z.infer<typeof runnerMergeResultSchema>;

export const runnerPrStateSchema = z.object({
  state: z.enum(["draft", "open", "merged", "closed"]),
  mergeSha: z.string().optional(),
  mergedAt: isoDateSchema.optional(),
});
export type RunnerPrState = z.infer<typeof runnerPrStateSchema>;

/** `POST /api/deploy/github/run-token` on the cloud API. */
export const runTokenRequestSchema = z.object({
  repo: sprintRepoSchema,
  kind: sprintSlotKindSchema,
});
export type RunTokenRequest = z.infer<typeof runTokenRequestSchema>;

export const runTokenResponseSchema = z.object({
  token: z.string(),
  expiresAt: isoDateSchema,
  permissions: z.record(z.string(), z.string()),
});
export type RunTokenResponse = z.infer<typeof runTokenResponseSchema>;
