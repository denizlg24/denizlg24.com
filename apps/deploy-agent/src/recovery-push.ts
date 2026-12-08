import type {
  AgentDeploymentRequest,
  DeploymentStatusUpdate,
} from "@repo/schemas/cloud";

import type { BuildLog, BuildLogStore } from "./build-log";
import type { SerialQueue } from "./concurrency";
import type { Exec } from "./exec";
import type { PublishedRecoveryImage } from "./recovery-image";

export interface RecoveryPushJob {
  request: AgentDeploymentRequest;
  /** The local image the push reads. */
  localImage: string;
  /** The `ready` report already sent; heartbeats and the final write repeat it. */
  serving: DeploymentStatusUpdate;
}

export type RecoveryImagePublisher = (input: {
  exec: Exec;
  log: BuildLog;
  request: AgentDeploymentRequest;
  localImage: string;
  registryPrefix: string;
  signal: AbortSignal;
}) => Promise<PublishedRecoveryImage>;

export interface RecoveryPushSchedulerOptions {
  exec: Exec;
  logs: Pick<BuildLogStore, "open" | "close">;
  /** The agent's serial push queue, shared with `publish-recovery`. */
  queue: SerialQueue;
  publisher: RecoveryImagePublisher;
  registryPrefix: string;
  report: (
    deploymentId: string,
    update: DeploymentStatusUpdate,
  ) => Promise<void>;
  /** How often a waiting or running push refreshes the row's heartbeat. */
  heartbeatMs: number;
  reportAttempts?: number;
  reportRetryDelayMs?: number;
  logger?: {
    info: (message: string, fields?: Record<string, unknown>) => void;
    error: (message: string, fields?: Record<string, unknown>) => void;
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The disaster-recovery push, off the run that produced the image.
 *
 * It used to be the last step of the deployment, so a run stayed in flight —
 * against the agent's in-flight cap, with its status stuck on `backing-up` —
 * for as long as an upload to GHCR queued behind the others took. Now the run
 * ends once the site is serving and the superseded container is gone, and this
 * carries on without it, on the same serial queue `publish-recovery` uses so
 * pushes never share the uplink.
 *
 * The invariant it keeps is the one DR depends on: a live deployment with no
 * recovery image stops every backup on both hosts. Until the digest is recorded
 * the row stays `ready` + `backing-up` and this refreshes its heartbeat, which
 * is what tells `forge_recovery_publish` the push is in hand; if the agent dies
 * the heartbeat goes stale and that job republishes. A push that fails clears
 * the phase and records nothing, which makes the row an immediate candidate for
 * the same job. The final report is made inside the queued task so a reboot
 * drain, which waits on the queue, also waits for the digest to be written.
 */
export function createRecoveryPushScheduler(
  options: RecoveryPushSchedulerOptions,
): { schedule: (job: RecoveryPushJob) => Promise<void> } {
  const attempts = options.reportAttempts ?? 4;
  const retryDelayMs = options.reportRetryDelayMs ?? 2_000;

  const reportFinal = async (
    deploymentId: string,
    update: DeploymentStatusUpdate,
  ): Promise<void> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await options.report(deploymentId, update);
        return;
      } catch (error) {
        if (attempt >= attempts) {
          // The image is pushed; only the row's reference is missing, which the
          // republish job restores from the registry on its next run.
          options.logger?.error("recovery reference not recorded", {
            deploymentId,
            error: errorMessage(error),
          });
          return;
        }
        await delay(retryDelayMs * attempt);
      }
    }
  };

  const run = async (
    job: RecoveryPushJob,
    stopHeartbeat: () => Promise<void>,
  ): Promise<void> => {
    const deploymentId = job.request.deploymentId;
    const log = await options.logs.open(deploymentId, { append: true });
    let update: DeploymentStatusUpdate = { ...job.serving, phase: null };
    try {
      const published = await options.publisher({
        exec: options.exec,
        log,
        request: job.request,
        localImage: job.localImage,
        registryPrefix: options.registryPrefix,
        signal: new AbortController().signal,
      });
      update = {
        ...job.serving,
        imageTag: published.reference,
        imageDigest: published.digest,
        phase: null,
      };
    } catch (error) {
      log.note(`recovery image publish failed: ${errorMessage(error)}`);
    } finally {
      await options.logs.close(deploymentId).catch(() => {});
    }
    await stopHeartbeat();
    await reportFinal(deploymentId, update);
  };

  return {
    schedule: (job) => {
      const deploymentId = job.request.deploymentId;
      let done = false;
      let inFlight: Promise<void> = Promise.resolve();
      const heartbeat = setInterval(() => {
        if (done) return;
        inFlight = options
          .report(deploymentId, { ...job.serving, phase: "backing-up" })
          .catch((error: unknown) => {
            options.logger?.error("recovery heartbeat failed", {
              deploymentId,
              error: errorMessage(error),
            });
          });
      }, options.heartbeatMs);
      heartbeat.unref?.();
      const stopHeartbeat = async (): Promise<void> => {
        done = true;
        clearInterval(heartbeat);
        await inFlight;
      };

      // Handed to the queue synchronously, so a drain that starts afterwards
      // already counts it. A queue that is draining refuses it; the failure path
      // below then clears the phase and leaves the row to the republish job.
      const task = options.queue(() => run(job, stopHeartbeat));
      return task.catch(async (error: unknown) => {
        await stopHeartbeat();
        options.logger?.error("recovery push not run", {
          deploymentId,
          error: errorMessage(error),
        });
        await reportFinal(deploymentId, { ...job.serving, phase: null });
      });
    },
  };
}
