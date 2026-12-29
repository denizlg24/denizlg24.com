import type {
  VivadoDesign,
  VivadoJob,
  VivadoMetrics,
  VivadoTiming,
} from "@repo/schemas/cloud";
import { vivadoDesignSchema } from "@repo/schemas/cloud";

export const START = Date.parse("2026-12-29T10:00:00.000Z");
export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const at = (ms: number) => new Date(START + ms).toISOString();

export const design = (
  overrides: Partial<VivadoDesign> = {},
): VivadoDesign => ({
  ...vivadoDesignSchema.parse({}),
  ...overrides,
});

export const timing = (
  overrides: Partial<VivadoTiming> = {},
): VivadoTiming => ({
  wnsNs: null,
  tnsNs: null,
  setupFailing: 0,
  whsNs: null,
  thsNs: null,
  holdFailing: 0,
  wpwsNs: null,
  clocks: [],
  ...overrides,
});

export const metrics = (
  overrides: Partial<VivadoMetrics> = {},
): VivadoMetrics => ({
  from: "route",
  timing: null,
  utilization: [],
  power: null,
  drc: null,
  methodology: null,
  lint: null,
  unroutedNets: null,
  ...overrides,
});

/** `n` makes the id, and the later the job the larger. */
export const job = (
  n: number,
  overrides: Partial<VivadoJob> = {},
): VivadoJob => ({
  id: n.toString(16).padStart(32, "0"),
  projectId: "blinky",
  flow: "impl",
  label: null,
  origin: "dashboard",
  command: "impl top",
  design: null,
  git: null,
  status: "succeeded",
  position: null,
  createdAt: at(n * HOUR),
  startedAt: at(n * HOUR),
  finishedAt: at(n * HOUR + 10 * MINUTE),
  timeoutMinutes: 360,
  exitCode: 0,
  error: null,
  stages: [],
  messages: { error: 0, critical: 0, warning: 0, info: 0 },
  metrics: null,
  retryOf: null,
  ...overrides,
});
