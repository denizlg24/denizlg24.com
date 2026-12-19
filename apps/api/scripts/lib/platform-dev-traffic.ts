import { createHash } from "node:crypto";

import type { Database } from "@repo/cloud-core";
import { metricsSamples } from "@repo/cloud-core/db/schema";

const STEP_MS = 30_000;
const BACKFILL_MS = 60 * 60_000;

/** Stable per deployment, so a route keeps its character across restarts. */
function profile(deploymentId: string): {
  perSample: number;
  errorShare: number;
  p95Ms: number;
} {
  const digest = createHash("sha256").update(deploymentId).digest();
  const busy = (digest[0] ?? 0) / 255;
  const flaky = (digest[1] ?? 0) / 255;
  return {
    perSample: Math.round(2 + busy ** 2 * 240),
    errorShare: flaky > 0.96 ? 0.06 + (flaky - 0.96) * 2 : flaky * 0.004,
    p95Ms: Math.round(40 + ((digest[2] ?? 0) / 255) * 900),
  };
}

function samplesAt(ts: Date, deploymentIds: readonly string[]) {
  return deploymentIds.flatMap((id) => {
    const { perSample, errorShare, p95Ms } = profile(id);
    const jitter = 0.6 + Math.random() * 0.8;
    const count = Math.round(perSample * jitter);
    const errors = Math.round(count * errorShare * (0.5 + Math.random()));
    const latency = p95Ms * (0.8 + Math.random() * 0.5);
    return [
      {
        ts,
        kind: "forge-container",
        key: `${id}:requests.count`,
        value: count,
      },
      { ts, kind: "forge-container", key: `${id}:requests.5xx`, value: errors },
      {
        ts,
        kind: "forge-container",
        key: `${id}:request.duration_ms.p95`,
        value: latency,
      },
    ];
  });
}

/**
 * Request samples for the live deployments, as the real monitor stores them
 * from the agent's access logs, which the dev agent does not have: an hour of
 * backfill, then one sample every 30 s while platform-dev runs.
 */
export async function startDevTraffic(options: {
  db: Database;
  liveDeploymentIds: () => Promise<string[]>;
}): Promise<() => void> {
  const write = async (stamps: Date[]) => {
    const ids = await options.liveDeploymentIds();
    if (ids.length === 0) return;
    const rows = stamps.flatMap((ts) => samplesAt(ts, ids));
    for (let index = 0; index < rows.length; index += 2_000) {
      await options.db
        .insert(metricsSamples)
        .values(rows.slice(index, index + 2_000))
        .onConflictDoNothing();
    }
  };
  const now = Math.floor(Date.now() / STEP_MS) * STEP_MS;
  const backfill: Date[] = [];
  for (let at = now - BACKFILL_MS; at <= now; at += STEP_MS) {
    backfill.push(new Date(at));
  }
  await write(backfill);
  const timer = setInterval(() => {
    void write([new Date(Math.floor(Date.now() / STEP_MS) * STEP_MS)]).catch(
      () => undefined,
    );
  }, STEP_MS);
  return () => clearInterval(timer);
}
