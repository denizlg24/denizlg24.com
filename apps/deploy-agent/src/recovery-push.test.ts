import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import type { DeploymentStatusUpdate } from "@repo/schemas/cloud";

import { BuildLogStore } from "./build-log";
import { createSerialQueue, type SerialQueue } from "./concurrency";
import { deploymentRequest, fakeExec, withTempDir } from "./fixtures";
import {
  createRecoveryPushScheduler,
  type RecoveryImagePublisher,
  type RecoveryPushJob,
  type RecoveryPushSchedulerOptions,
} from "./recovery-push";

const DIGEST = `sha256:${"c".repeat(64)}`;
const LOCAL_IMAGE = "forge/hello-world:0000000-abcdef12";

interface Report {
  deploymentId: string;
  update: DeploymentStatusUpdate;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function servingJob(): RecoveryPushJob {
  const request = deploymentRequest({ kind: "production" });
  return {
    request,
    localImage: LOCAL_IMAGE,
    serving: {
      status: "ready",
      phase: "backing-up",
      port: 24_001,
      containerId: "container-abc",
      imageTag: LOCAL_IMAGE,
      imageDigest: null,
      resolvedBuilder: "nixpacks",
      imageSizeBytes: 4_096,
      buildDurationMs: 1_234,
      error: null,
    },
  };
}

function succeeding(): RecoveryImagePublisher {
  return async ({ request }) => ({
    reference: `ghcr.io/denizlg24/forge-recovery/${request.projectSlug}@${DIGEST}`,
    digest: DIGEST,
    deploymentTag: "test",
  });
}

function harness(
  dir: string,
  overrides: Partial<RecoveryPushSchedulerOptions> = {},
) {
  const reports: Report[] = [];
  const queue = overrides.queue ?? createSerialQueue();
  const logs = new BuildLogStore({ root: join(dir, "logs") });
  const scheduler = createRecoveryPushScheduler({
    exec: fakeExec().exec,
    logs,
    queue,
    publisher: succeeding(),
    registryPrefix: "ghcr.io/denizlg24/forge-recovery",
    report: async (deploymentId, update) => {
      reports.push({ deploymentId, update });
    },
    heartbeatMs: 5,
    reportRetryDelayMs: 1,
    logger: { info: () => {}, error: () => {} },
    ...overrides,
  });
  return { scheduler, reports, queue, logs };
}

function finals(reports: readonly Report[]): Report[] {
  return reports.filter((entry) => entry.update.phase === null);
}

function heartbeats(reports: readonly Report[]): Report[] {
  return reports.filter((entry) => entry.update.phase === "backing-up");
}

/** Holds the queue until released, so a push scheduled behind it waits. */
function occupy(queue: SerialQueue): () => void {
  const gate = deferred();
  void queue(() => gate.promise);
  return gate.resolve;
}

describe("createRecoveryPushScheduler", () => {
  it("heartbeats the serving update while the push waits in the queue", async () => {
    await withTempDir(async (dir) => {
      const { scheduler, reports, queue } = harness(dir);
      const release = occupy(queue);
      const job = servingJob();

      const done = scheduler.schedule(job);
      await Bun.sleep(40);

      const waiting = heartbeats(reports);
      expect(waiting.length).toBeGreaterThanOrEqual(2);
      for (const entry of waiting) {
        expect(entry.deploymentId).toBe(job.request.deploymentId);
        expect(entry.update).toEqual({ ...job.serving, phase: "backing-up" });
      }
      expect(finals(reports)).toHaveLength(0);

      release();
      await done;
    });
  });

  it("heartbeats while the push itself runs", async () => {
    await withTempDir(async (dir) => {
      const pushing = deferred();
      const { scheduler, reports } = harness(dir, {
        publisher: async (input) => {
          await pushing.promise;
          return succeeding()(input);
        },
      });
      const job = servingJob();

      const done = scheduler.schedule(job);
      await Bun.sleep(40);

      expect(heartbeats(reports).length).toBeGreaterThanOrEqual(2);
      expect(finals(reports)).toHaveLength(0);

      pushing.resolve();
      await done;
    });
  });

  it("stops heartbeating before the final report", async () => {
    await withTempDir(async (dir) => {
      const pushing = deferred();
      const { scheduler, reports } = harness(dir, {
        publisher: async (input) => {
          await pushing.promise;
          return succeeding()(input);
        },
      });

      const done = scheduler.schedule(servingJob());
      await Bun.sleep(20);
      pushing.resolve();
      await done;
      const settled = reports.length;
      await Bun.sleep(40);

      expect(reports.length).toBe(settled);
      expect(reports.at(-1)?.update.phase).toBeNull();
    });
  });

  it("finishes with the pushed reference, its digest and the phase cleared", async () => {
    await withTempDir(async (dir) => {
      const { scheduler, reports } = harness(dir);
      const job = servingJob();

      await scheduler.schedule(job);

      const final = finals(reports);
      expect(final).toHaveLength(1);
      expect(final[0]?.deploymentId).toBe(job.request.deploymentId);
      expect(final[0]?.update).toEqual({
        ...job.serving,
        imageTag: `ghcr.io/denizlg24/forge-recovery/hello-world@${DIGEST}`,
        imageDigest: DIGEST,
        phase: null,
      });
    });
  });

  it("hands the publisher the job's local image and request", async () => {
    await withTempDir(async (dir) => {
      const seen: { localImage: string; deploymentId: string }[] = [];
      const { scheduler } = harness(dir, {
        publisher: async (input) => {
          seen.push({
            localImage: input.localImage,
            deploymentId: input.request.deploymentId,
          });
          return succeeding()(input);
        },
      });
      const job = servingJob();

      await scheduler.schedule(job);

      expect(seen).toEqual([
        { localImage: LOCAL_IMAGE, deploymentId: job.request.deploymentId },
      ]);
    });
  });

  it("clears the phase and records no digest when the push fails", async () => {
    await withTempDir(async (dir) => {
      const { scheduler, reports } = harness(dir, {
        publisher: async () => {
          throw new Error("push recovery image timed out after 900000ms");
        },
      });
      const job = servingJob();

      await scheduler.schedule(job);

      const final = finals(reports);
      expect(final).toHaveLength(1);
      expect(final[0]?.update.status).toBe("ready");
      expect(final[0]?.update.phase).toBeNull();
      expect(final[0]?.update.imageDigest ?? null).toBeNull();
    });
  });

  it("clears the phase without pushing when the queue is draining", async () => {
    await withTempDir(async (dir) => {
      let published = 0;
      const { scheduler, reports, queue } = harness(dir, {
        publisher: async (input) => {
          published += 1;
          return succeeding()(input);
        },
      });
      const reopen = await queue.drain(1_000);
      expect(reopen).not.toBeNull();

      await scheduler.schedule(servingJob());

      expect(published).toBe(0);
      const final = finals(reports);
      expect(final).toHaveLength(1);
      expect(final[0]?.update.status).toBe("ready");
      expect(final[0]?.update.imageDigest ?? null).toBeNull();
      reopen?.();
    });
  });

  it("retries a failing final report until it lands", async () => {
    await withTempDir(async (dir) => {
      const attempts: DeploymentStatusUpdate[] = [];
      const { scheduler } = harness(dir, {
        report: async (_deploymentId, update) => {
          if (update.phase !== null) return;
          attempts.push(update);
          if (attempts.length < 4) throw new Error("control plane unreachable");
        },
      });

      await scheduler.schedule(servingJob());

      expect(attempts).toHaveLength(4);
      expect(attempts.at(-1)?.imageDigest).toBe(DIGEST);
    });
  });

  it("gives up on the final report after the configured attempts without throwing", async () => {
    await withTempDir(async (dir) => {
      let attempts = 0;
      const { scheduler } = harness(dir, {
        reportAttempts: 3,
        report: async (_deploymentId, update) => {
          if (update.phase !== null) return;
          attempts += 1;
          throw new Error("control plane unreachable");
        },
      });

      await scheduler.schedule(servingJob());

      expect(attempts).toBe(3);
    });
  });

  it("makes the final report inside the queued task, so a drain waits for it", async () => {
    await withTempDir(async (dir) => {
      const reporting = deferred();
      const finalStarted = deferred();
      let finalLanded = false;
      const { scheduler, queue } = harness(dir, {
        report: async (_deploymentId, update) => {
          if (update.phase !== null) return;
          finalStarted.resolve();
          await reporting.promise;
          finalLanded = true;
        },
      });

      const done = scheduler.schedule(servingJob());
      await finalStarted.promise;
      let drained = false;
      const draining = queue.drain(5_000).then((reopen) => {
        drained = true;
        return reopen;
      });
      await Bun.sleep(30);

      expect(drained).toBe(false);
      reporting.resolve();
      const reopen = await draining;
      expect(finalLanded).toBe(true);
      expect(reopen).not.toBeNull();
      reopen?.();
      await done;
    });
  });

  it("appends the push to the deployment's build log instead of replacing it", async () => {
    await withTempDir(async (dir) => {
      const { scheduler, logs } = harness(dir, {
        publisher: async (input) => {
          input.log.note("pushing the recovery image");
          return succeeding()(input);
        },
      });
      const job = servingJob();
      const build = await logs.open(job.request.deploymentId);
      build.write("step 7/7: next build finished\n");
      await logs.close(job.request.deploymentId);

      await scheduler.schedule(job);

      const lines: string[] = [];
      for await (const line of logs.stream(job.request.deploymentId))
        lines.push(line);
      const text = lines.join("\n");
      expect(text).toContain("step 7/7: next build finished");
      expect(text).toContain("pushing the recovery image");
      expect(text.indexOf("step 7/7")).toBeLessThan(
        text.indexOf("pushing the recovery image"),
      );
    });
  });
});
