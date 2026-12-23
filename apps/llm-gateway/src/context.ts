import type pg from "pg";
import type { Authenticator } from "./auth";
import type { BodyBudget } from "./body";
import type { ConfigCache } from "./config";
import type { Database } from "./db";
import type { EvalWorker } from "./eval/worker";
import type { Limits } from "./limits";
import type { Metrics } from "./metrics";
import type { Pipeline } from "./pipeline";
import type { Queues } from "./queue";
import type { Safety } from "./safety";
import type { EngineHealth } from "./sampler";
import type { UpstreamKeys } from "./upstream";

export interface Context {
  options: {
    internalToken: string;
    metricsToken?: string;
    consoleUrl: string;
    version: string;
    upstreamKeys: UpstreamKeys;
    keepaliveMs: number;
  };
  safety: Safety;
  auth: Authenticator;
  bodies: BodyBudget;
  startedAt: Date;
  pool: pg.Pool;
  db: Database;
  config: ConfigCache;
  limits: Limits;
  queues: Queues;
  metrics: Metrics;
  pipeline: Pipeline;
  health: Map<string, EngineHealth>;
  evals: EvalWorker | null;
}

export type AppEnv = {
  Bindings: { ip: string | null };
  Variables: { requestId: string };
};
