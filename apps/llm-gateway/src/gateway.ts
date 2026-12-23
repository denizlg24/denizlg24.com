import { randomBytes } from "node:crypto";
import { createApp } from "./app";
import { Authenticator } from "./auth";
import { BodyBudget } from "./body";
import { ConfigCache } from "./config";
import type { Context } from "./context";
import {
  createDatabase,
  createPool,
  INSTANCE_ID_LENGTH,
  LOCKS,
  LockSession,
  prepareDatabase,
  recoverOrphans,
} from "./db";
import { EvalWorker } from "./eval/worker";
import { Limits } from "./limits";
import { Metrics } from "./metrics";
import { Pipeline } from "./pipeline";
import { Queues } from "./queue";
import { Repeating } from "./repeat";
import { applyRetention } from "./retention";
import { DEFAULT_SAFETY, type Safety } from "./safety";
import { type EngineHealth, Sampler } from "./sampler";

export interface GatewayOptions {
  databaseUrl: string;
  internalToken: string;
  metricsToken?: string;
  consoleUrl: string;
  version: string;
  upstreamKeys: Record<string, string | undefined>;
  gpuMetricsUrl?: string;
  keepaliveMs?: number;
  background?: boolean;
  safety?: Partial<Safety>;
}

export interface Gateway {
  fetch(request: Request, info?: { ip: string | null }): Promise<Response>;
  stop(): Promise<void>;
}

const LOCK_CHECK_MS = 10_000;
const RECOVERY_MS = 60_000;
const SAMPLE_MS = 15_000;
const RETENTION_MS = 3_600_000;

export async function createGateway(options: GatewayOptions): Promise<Gateway> {
  await prepareDatabase(options.databaseUrl);

  const pool = createPool(options.databaseUrl);
  const db = createDatabase(pool);
  const instanceId = randomBytes(INSTANCE_ID_LENGTH / 2).toString("hex");
  const instanceLock = new LockSession(options.databaseUrl, async (client) => {
    await client.query("select pg_advisory_lock($1, hashtext($2))", [
      LOCKS.instance,
      instanceId,
    ]);
  });
  try {
    await instanceLock.connect();
    await recoverOrphans(db, instanceLock, instanceId);
  } catch (error) {
    await instanceLock.close();
    await pool.end();
    throw error;
  }

  const queues = new Queues();
  const config = new ConfigCache(db, (rows) => queues.configure(rows));
  const limits = new Limits(db);
  const metrics = new Metrics();
  const health = new Map<string, EngineHealth>();
  const keepaliveMs = options.keepaliveMs ?? 15_000;
  const safety: Safety = { ...DEFAULT_SAFETY, ...options.safety };
  const pipeline = new Pipeline({
    db,
    config,
    limits,
    queues,
    metrics,
    upstreamKeys: options.upstreamKeys,
    keepaliveMs,
    safety,
    instanceId,
  });

  const background = options.background ?? true;
  const evalLock = new LockSession(options.databaseUrl);
  const evals = background
    ? new EvalWorker({ db, config, pipeline, lock: evalLock })
    : null;
  // Reconnecting takes the lock again; without it the traces look orphaned.
  const heartbeat = new Repeating("instance lock", LOCK_CHECK_MS, async () => {
    if (!(await instanceLock.alive())) await instanceLock.connect();
  });
  const loops = [heartbeat];
  if (background) {
    const sampler = new Sampler({
      db,
      config,
      queues,
      health,
      upstreamKeys: options.upstreamKeys,
      gpuMetricsUrl: options.gpuMetricsUrl,
    });
    const retention: Repeating = new Repeating("retention", RETENTION_MS, () =>
      applyRetention(db, config, () => retention.stopped),
    );
    const recovery = new Repeating("trace recovery", RECOVERY_MS, () =>
      recoverOrphans(db, instanceLock, instanceId),
    );
    const sampling = new Repeating("sampler", SAMPLE_MS, () =>
      sampler.sample(),
    );
    sampling.start();
    retention.start();
    recovery.start(RECOVERY_MS);
    loops.push(sampling, retention, recovery);
    evals?.start();
  }
  heartbeat.start(LOCK_CHECK_MS);

  const context: Context = {
    options: { ...options, keepaliveMs },
    safety,
    auth: new Authenticator(config, metrics),
    bodies: new BodyBudget(safety.bodyBudgetBytes, safety.bodyReadMs),
    startedAt: new Date(),
    pool,
    db,
    config,
    limits,
    queues,
    metrics,
    pipeline,
    health,
    evals,
  };
  const app = createApp(context);

  const shutDown = async () => {
    evals?.halt();
    const loopsStopped = Promise.all(loops.map((loop) => loop.stop()));
    await pipeline.stop();
    await Promise.all([loopsStopped, evals?.stop()]);
    await Promise.all([instanceLock.close(), evalLock.close()]);
    await pool.end();
  };
  let stopping: Promise<void> | null = null;

  return {
    async fetch(request, info) {
      if (stopping) {
        return Response.json(
          {
            error: {
              message: "The gateway is shutting down",
              type: "server_error",
              code: "gateway_restarted",
              param: null,
            },
          },
          { status: 503, headers: { "retry-after": "1" } },
        );
      }
      return app.fetch(request, { ip: info?.ip ?? null });
    },
    stop() {
      stopping ??= shutDown();
      return stopping;
    },
  };
}
