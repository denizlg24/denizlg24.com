import { z } from "zod";

import {
  codingRunTerminalPageSchema,
  type TerminalInputEvent,
  terminalInputEventSchema,
} from "../terminal-relay";
import { cloudDateTimeSchema } from "./common";

/**
 * The FPGA workstation on Forge: `apps/vivado` serves this, the cloud API
 * (`/api/vivado`) and web (`/api/admin/vivado`) relay it unchanged.
 */

/** A project is a directory under `/work`, so `git clone` in the shell makes one. */
export const vivadoProjectIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "Use letters, digits, . _ or -");

export const vivadoJobIdSchema = z.string().regex(/^[a-f0-9]{32}$/);
export const vivadoTerminalIdSchema = z.string().regex(/^[a-z0-9]{8,32}$/);

/** Relative, inside the project, and never an option to the tool reading it. */
export const vivadoPathSchema = z
  .string()
  .min(1)
  .max(500)
  .refine(
    (path) =>
      !path.startsWith("/") &&
      !path.startsWith("-") &&
      !/[\0\n\r]/.test(path) &&
      !path.split("/").includes(".."),
    "Use a path inside the project",
  );

const identifierSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_$.]{0,127}$/, "Not a valid HDL name");

const partSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{3,63}$/i, "Not a valid part");

const defineValueSchema = z
  .string()
  .max(200)
  .regex(/^[^\0\n\r]*$/);

export const VIVADO_FLOWS = [
  "lint",
  "sim",
  "synth",
  "impl",
  "bitstream",
  "script",
] as const;
export const vivadoFlowSchema = z.enum(VIVADO_FLOWS);
export type VivadoFlow = z.infer<typeof vivadoFlowSchema>;

export const VIVADO_SYNTH_DIRECTIVES = [
  "Default",
  "RuntimeOptimized",
  "AreaOptimized_high",
  "AreaOptimized_medium",
  "AlternateRoutability",
  "AreaMapLargeShiftRegToBRAM",
  "AreaMultThresholdDSP",
  "FewerCarryChains",
  "PerformanceOptimized",
] as const;

export const VIVADO_PLACE_DIRECTIVES = [
  "Default",
  "Explore",
  "ExtraNetDelay_high",
  "ExtraPostPlacementOpt",
  "ExtraTimingOpt",
  "AltSpreadLogic_high",
  "SpreadLogic_high",
  "WLDrivenBlockPlacement",
  "RuntimeOptimized",
  "Quick",
] as const;

export const VIVADO_ROUTE_DIRECTIVES = [
  "Default",
  "Explore",
  "AggressiveExplore",
  "NoTimingRelaxation",
  "MoreGlobalIterations",
  "HigherDelayCost",
  "RuntimeOptimized",
  "Quick",
] as const;

export const VIVADO_FLATTEN_MODES = ["rebuilt", "full", "none"] as const;

/** What a project builds. Saved on the project, copied onto each job. */
export const vivadoDesignSchema = z.object({
  /**
   * An existing `.xpr` runs its own synth_1 and impl_1 with its own files; the
   * lists below then feed only simulation.
   */
  xpr: vivadoPathSchema.nullable().default(null),
  /** Null leaves it to the `.xpr`, or refuses the job without one. */
  top: identifierSchema.nullable().default(null),
  part: partSchema.nullable().default(null),
  /** Globs relative to the project. */
  sources: z
    .array(vivadoPathSchema)
    .max(200)
    .default(["**/*.v", "**/*.sv", "**/*.vhd", "**/*.vhdl"]),
  constraints: z.array(vivadoPathSchema).max(50).default(["**/*.xdc"]),
  /** Matches are left out of `sources` for everything but simulation. */
  simSources: z
    .array(vivadoPathSchema)
    .max(200)
    .default(["**/tb/**", "**/sim/**", "**/*_tb.*", "**/tb_*", "**/tb.*"]),
  /** `.xci` and `.bd` files. */
  ip: z.array(vivadoPathSchema).max(100).default(["**/*.xci", "**/*.bd"]),
  includeDirs: z.array(vivadoPathSchema).max(50).default([]),
  defines: z.record(identifierSchema, defineValueSchema).default({}),
  generics: z.record(identifierSchema, defineValueSchema).default({}),
  synthDirective: z.enum(VIVADO_SYNTH_DIRECTIVES).default("Default"),
  flatten: z.enum(VIVADO_FLATTEN_MODES).default("rebuilt"),
  /** Builds a core on its own, without I/O buffers or a bitstream. */
  outOfContext: z.boolean().default(false),
  placeDirective: z.enum(VIVADO_PLACE_DIRECTIVES).default("Default"),
  routeDirective: z.enum(VIVADO_ROUTE_DIRECTIVES).default("Default"),
  physOpt: z.boolean().default(true),
  simTop: identifierSchema.nullable().default(null),
  /** `run` argument of xsim, unless `$finish` comes first. */
  simTime: z
    .string()
    .regex(/^\d+\s?(fs|ps|ns|us|ms|s)$/, "For example 100 us")
    .default("1 ms"),
  script: vivadoPathSchema.nullable().default(null),
  scriptArgs: z.array(defineValueSchema.min(1)).max(50).default([]),
});
export type VivadoDesign = z.infer<typeof vivadoDesignSchema>;
export type VivadoDesignInput = z.input<typeof vivadoDesignSchema>;

/** Every field optional and no defaults, so a PATCH never resets the rest. */
export const vivadoDesignPatchSchema = z
  .object({
    xpr: vivadoPathSchema.nullable(),
    top: identifierSchema.nullable(),
    part: partSchema.nullable(),
    sources: z.array(vivadoPathSchema).max(200),
    constraints: z.array(vivadoPathSchema).max(50),
    simSources: z.array(vivadoPathSchema).max(200),
    ip: z.array(vivadoPathSchema).max(100),
    includeDirs: z.array(vivadoPathSchema).max(50),
    defines: z.record(identifierSchema, defineValueSchema),
    generics: z.record(identifierSchema, defineValueSchema),
    synthDirective: z.enum(VIVADO_SYNTH_DIRECTIVES),
    flatten: z.enum(VIVADO_FLATTEN_MODES),
    outOfContext: z.boolean(),
    placeDirective: z.enum(VIVADO_PLACE_DIRECTIVES),
    routeDirective: z.enum(VIVADO_ROUTE_DIRECTIVES),
    physOpt: z.boolean(),
    simTop: identifierSchema.nullable(),
    simTime: z
      .string()
      .regex(/^\d+\s?(fs|ps|ns|us|ms|s)$/, "For example 100 us"),
    script: vivadoPathSchema.nullable(),
    scriptArgs: z.array(defineValueSchema.min(1)).max(50),
  })
  .partial();
export type VivadoDesignPatch = z.infer<typeof vivadoDesignPatchSchema>;

export const vivadoGitSchema = z.object({
  /** Null before the first commit. */
  commit: z.string().nullable(),
  /** Null on a detached head. */
  branch: z.string().nullable(),
  subject: z.string().nullable(),
  remote: z.string().nullable(),
  dirty: z.boolean(),
  /** Commits the last fetch found upstream but not here; null without an upstream. */
  behind: z.number().int().nonnegative().nullable(),
});
export type VivadoGit = z.infer<typeof vivadoGitSchema>;

export const VIVADO_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
] as const;
export const vivadoJobStatusSchema = z.enum(VIVADO_JOB_STATUSES);
export type VivadoJobStatus = z.infer<typeof vivadoJobStatusSchema>;

export function isVivadoJobActive(status: VivadoJobStatus): boolean {
  return status === "queued" || status === "running";
}

export const vivadoStageSchema = z.object({
  /** `synth_design`, `route_design`…: the Vivado command, or a flow's own step. */
  id: z.string(),
  status: z.enum(["running", "done", "failed"]),
  startedAt: cloudDateTimeSchema.nullable(),
  finishedAt: cloudDateTimeSchema.nullable(),
});
export type VivadoStage = z.infer<typeof vivadoStageSchema>;

export const vivadoTimingSchema = z.object({
  /** Null slacks mean no constrained path of that kind. */
  wnsNs: z.number().nullable(),
  tnsNs: z.number().nullable(),
  setupFailing: z.number().int().nonnegative(),
  whsNs: z.number().nullable(),
  thsNs: z.number().nullable(),
  holdFailing: z.number().int().nonnegative(),
  wpwsNs: z.number().nullable(),
  clocks: z.array(
    z.object({
      name: z.string(),
      periodNs: z.number(),
      wnsNs: z.number().nullable(),
      /** `1000 / (period - wns)`; null without a setup path. */
      fmaxMhz: z.number().nullable(),
    }),
  ),
});
export type VivadoTiming = z.infer<typeof vivadoTimingSchema>;

export const VIVADO_RESOURCES = [
  "LUT",
  "LUTRAM",
  "FF",
  "BRAM",
  "URAM",
  "DSP",
  "IO",
  "BUFG",
  "MMCM",
  "PLL",
] as const;
export const vivadoUtilizationSchema = z.object({
  resource: z.enum(VIVADO_RESOURCES),
  /** Fractional for BRAM: a RAMB18 is half a tile. */
  used: z.number().nonnegative(),
  available: z.number().nonnegative(),
});
export type VivadoUtilization = z.infer<typeof vivadoUtilizationSchema>;

export const vivadoRuleSchema = z.object({
  rule: z.string(),
  severity: z.string(),
  description: z.string(),
  count: z.number().int().nonnegative(),
});
export type VivadoRule = z.infer<typeof vivadoRuleSchema>;

/** Read from the newest report of each kind the job wrote. */
export const vivadoMetricsSchema = z.object({
  /** `synth` figures are estimates; `route` ones are final. */
  from: z.enum(["synth", "place", "route"]).nullable(),
  timing: vivadoTimingSchema.nullable(),
  utilization: z.array(vivadoUtilizationSchema),
  power: z
    .object({
      totalW: z.number(),
      dynamicW: z.number(),
      staticW: z.number(),
      junctionC: z.number().nullable(),
    })
    .nullable(),
  drc: z.array(vivadoRuleSchema).nullable(),
  methodology: z.array(vivadoRuleSchema).nullable(),
  lint: z.array(vivadoRuleSchema).nullable(),
  unroutedNets: z.number().int().nonnegative().nullable(),
});
export type VivadoMetrics = z.infer<typeof vivadoMetricsSchema>;

export const VIVADO_MESSAGE_SEVERITIES = [
  "error",
  "critical",
  "warning",
  "info",
] as const;
export const vivadoMessageSeveritySchema = z.enum(VIVADO_MESSAGE_SEVERITIES);
export type VivadoMessageSeverity = z.infer<typeof vivadoMessageSeveritySchema>;

export const vivadoMessageCountsSchema = z.record(
  vivadoMessageSeveritySchema,
  z.number().int().nonnegative(),
);

export const vivadoMessageSchema = z.object({
  severity: vivadoMessageSeveritySchema,
  /** `Synth 8-7080`; null when Vivado printed none. */
  id: z.string().nullable(),
  text: z.string(),
  /** Relative to the project when the message named a file. */
  file: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  /** Identical messages are folded into one. */
  count: z.number().int().positive(),
});
export type VivadoMessage = z.infer<typeof vivadoMessageSchema>;

export const vivadoJobSchema = z.object({
  id: vivadoJobIdSchema,
  /** Null for a folder sent from the Mac's `vivado` command. */
  projectId: vivadoProjectIdSchema.nullable(),
  flow: vivadoFlowSchema,
  label: z.string().nullable(),
  origin: z.enum(["dashboard", "shell", "cli"]),
  /** What ran, in one line: `synth top xc7a100tcsg324-1`, `build.tcl -tclargs x`. */
  command: z.string(),
  design: vivadoDesignSchema.nullable(),
  git: vivadoGitSchema.nullable(),
  status: vivadoJobStatusSchema,
  /** 1 is next; null unless queued. */
  position: z.number().int().positive().nullable(),
  createdAt: cloudDateTimeSchema,
  startedAt: cloudDateTimeSchema.nullable(),
  finishedAt: cloudDateTimeSchema.nullable(),
  timeoutMinutes: z.number().int().positive(),
  exitCode: z.number().int().nullable(),
  error: z.string().nullable(),
  stages: z.array(vivadoStageSchema),
  messages: vivadoMessageCountsSchema,
  metrics: vivadoMetricsSchema.nullable(),
  /** The job this one repeats. */
  retryOf: vivadoJobIdSchema.nullable(),
});
export type VivadoJob = z.infer<typeof vivadoJobSchema>;

export const vivadoJobListSchema = z.object({
  jobs: z.array(vivadoJobSchema),
  /** Pass as `before` for the next page; null at the end. */
  nextBefore: z.string().nullable(),
});
export type VivadoJobList = z.infer<typeof vivadoJobListSchema>;

export const vivadoJobListQuerySchema = z.object({
  project: vivadoProjectIdSchema.optional(),
  status: vivadoJobStatusSchema.optional(),
  flow: vivadoFlowSchema.optional(),
  /** Matches the label, project, command and commit. */
  q: z.string().max(200).optional(),
  before: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const VIVADO_DEFAULT_TIMEOUT_MINUTES = 360;

export const createVivadoJobInputSchema = z.object({
  projectId: vivadoProjectIdSchema,
  flow: vivadoFlowSchema,
  label: z.string().trim().min(1).max(120).optional(),
  /** Over the project's saved design, for this job only. */
  design: vivadoDesignPatchSchema.optional(),
  /** Start ahead of everything already queued. */
  next: z.boolean().default(false),
  timeoutMinutes: z
    .number()
    .int()
    .min(1)
    .max(2_880)
    .default(VIVADO_DEFAULT_TIMEOUT_MINUTES),
});
export type CreateVivadoJobInput = z.input<typeof createVivadoJobInputSchema>;

export const moveVivadoJobInputSchema = z.object({
  to: z.enum(["front", "up", "down", "back"]),
});
export type MoveVivadoJobInput = z.infer<typeof moveVivadoJobInputSchema>;

export const VIVADO_ARTIFACT_KINDS = [
  "report",
  "bitstream",
  "checkpoint",
  "waveform",
  "log",
  "other",
] as const;
export const vivadoArtifactSchema = z.object({
  path: z.string(),
  kind: z.enum(VIVADO_ARTIFACT_KINDS),
  bytes: z.number().int().nonnegative(),
  modifiedAt: cloudDateTimeSchema,
});
export type VivadoArtifact = z.infer<typeof vivadoArtifactSchema>;

export const vivadoLogPageSchema = z.object({
  /** Byte offset to pass as the next `after`. */
  cursor: z.number().int().nonnegative(),
  data: z.string(),
  /** The first read of a long log starts late: `after` was omitted. */
  truncated: z.boolean(),
  /** The job ended and `cursor` is its last byte. */
  done: z.boolean(),
});
export type VivadoLogPage = z.infer<typeof vivadoLogPageSchema>;

export const vivadoProjectStateSchema = z.enum(["ready", "cloning", "failed"]);

export const vivadoProjectSchema = z.object({
  id: vivadoProjectIdSchema,
  state: vivadoProjectStateSchema,
  /** Why cloning failed. */
  error: z.string().nullable(),
  /** Null when the directory is not a repository. */
  git: vivadoGitSchema.nullable(),
  design: vivadoDesignSchema,
  createdAt: cloudDateTimeSchema,
  lastJob: vivadoJobSchema.nullable(),
  jobCount: z.number().int().nonnegative(),
});
export type VivadoProject = z.infer<typeof vivadoProjectSchema>;

export const gitRemoteSchema = z
  .string()
  .trim()
  .max(500)
  .regex(
    /^(https:\/\/[^\s@]+|git@[A-Za-z0-9.-]+:[^\s]+|[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+)$/,
    "Use owner/name, https:// or git@",
  );

export const createVivadoProjectInputSchema = z.object({
  /** Defaults to the repository's name. Required without one. */
  id: vivadoProjectIdSchema.optional(),
  /** `owner/name` means GitHub. */
  repository: gitRemoteSchema.optional(),
  ref: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/, "Not a branch or tag")
    .optional(),
  design: vivadoDesignPatchSchema.optional(),
});
export type CreateVivadoProjectInput = z.infer<
  typeof createVivadoProjectInputSchema
>;

export const updateVivadoProjectInputSchema = z.object({
  design: vivadoDesignPatchSchema,
});
export type UpdateVivadoProjectInput = z.infer<
  typeof updateVivadoProjectInputSchema
>;

/** Fast-forwards the current branch, or switches to `ref`. */
export const pullVivadoProjectInputSchema = z.object({
  ref: createVivadoProjectInputSchema.shape.ref,
});
export type PullVivadoProjectInput = z.infer<
  typeof pullVivadoProjectInputSchema
>;

export const vivadoFileSchema = z.object({
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  modifiedAt: cloudDateTimeSchema,
});
export type VivadoFile = z.infer<typeof vivadoFileSchema>;

/** The project's files, and what in them could fill its design. */
export const vivadoProjectFilesSchema = z.object({
  files: z.array(vivadoFileSchema),
  /** More files exist than are listed. */
  truncated: z.boolean(),
  /** Modules and entities nothing else instantiates, likeliest first. */
  tops: z.array(z.string()),
  /** The same among simulation sources. */
  simTops: z.array(z.string()),
  xprs: z.array(z.string()),
  scripts: z.array(z.string()),
  /** What the saved design's globs match now. */
  matched: z.object({
    sources: z.array(z.string()),
    constraints: z.array(z.string()),
    simSources: z.array(z.string()),
    ip: z.array(z.string()),
  }),
});
export type VivadoProjectFiles = z.infer<typeof vivadoProjectFilesSchema>;

export const vivadoPartSchema = z.object({
  name: z.string(),
  family: z.string(),
  device: z.string(),
  package: z.string(),
  speed: z.string(),
});
export type VivadoPart = z.infer<typeof vivadoPartSchema>;

export const vivadoRepositorySchema = z.object({
  /** `owner/name`. */
  name: z.string(),
  description: z.string().nullable(),
  private: z.boolean(),
  pushedAt: cloudDateTimeSchema.nullable(),
});
export type VivadoRepository = z.infer<typeof vivadoRepositorySchema>;

export const vivadoRepositoriesSchema = z.object({
  /** Null until `gh auth login` in a shell; public repositories still clone. */
  account: z.string().nullable(),
  repositories: z.array(vivadoRepositorySchema),
});
export type VivadoRepositories = z.infer<typeof vivadoRepositoriesSchema>;

export const vivadoOverviewSchema = z.object({
  version: z.string().nullable(),
  installed: z.boolean(),
  license: z.object({
    present: z.boolean(),
    expiresAt: cloudDateTimeSchema.nullable(),
  }),
  queue: z.object({
    paused: z.boolean(),
    queued: z.number().int().nonnegative(),
    running: vivadoJobSchema.nullable(),
  }),
  disk: z.object({
    freeBytes: z.number().int().nonnegative(),
    totalBytes: z.number().int().positive(),
    /** Below this no job is accepted. */
    reserveBytes: z.number().int().nonnegative(),
  }),
  /** The slice every tool shares; null where cgroups are missing. */
  memory: z
    .object({
      usedBytes: z.number().int().nonnegative(),
      limitBytes: z.number().int().positive().nullable(),
    })
    .nullable(),
  desktopRunning: z.boolean(),
});
export type VivadoOverview = z.infer<typeof vivadoOverviewSchema>;

export const updateVivadoQueueInputSchema = z.object({ paused: z.boolean() });

/**
 * `shell`: bash in the project with git and the Internet, no licence.
 * `tcl`: Vivado's console with the licence and no network.
 */
export const VIVADO_TERMINAL_KINDS = ["shell", "tcl"] as const;
export const vivadoTerminalKindSchema = z.enum(VIVADO_TERMINAL_KINDS);
export type VivadoTerminalKind = z.infer<typeof vivadoTerminalKindSchema>;

export const vivadoTerminalSchema = z.object({
  id: vivadoTerminalIdSchema,
  kind: vivadoTerminalKindSchema,
  projectId: vivadoProjectIdSchema.nullable(),
  /** A `tcl` terminal opened on this job's checkpoint. */
  jobId: vivadoJobIdSchema.nullable(),
  createdAt: cloudDateTimeSchema,
  lastActivityAt: cloudDateTimeSchema,
});
export type VivadoTerminal = z.infer<typeof vivadoTerminalSchema>;

export const createVivadoTerminalInputSchema = z.object({
  kind: vivadoTerminalKindSchema,
  projectId: vivadoProjectIdSchema.optional(),
  jobId: vivadoJobIdSchema.optional(),
});
export type CreateVivadoTerminalInput = z.infer<
  typeof createVivadoTerminalInputSchema
>;

/** The page and input shapes `@repo/agent-terminal` already speaks. */
export const vivadoTerminalPageSchema = codingRunTerminalPageSchema;
export const vivadoTerminalInputSchema = terminalInputEventSchema;
export type VivadoTerminalInput = TerminalInputEvent;

/** What the daemon posts to the API when a job ends. */
export const vivadoJobFinishedEventSchema = z.object({
  job: vivadoJobSchema,
});
export type VivadoJobFinishedEvent = z.infer<
  typeof vivadoJobFinishedEventSchema
>;

export const vivadoErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});
export type VivadoError = z.infer<typeof vivadoErrorSchema>;
