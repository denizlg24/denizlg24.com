import type {
  AgentDeploymentRequest,
  AgentPromotion,
  DeployModuleGraph,
  DeploymentStatusUpdate,
} from "@repo/schemas/cloud";

import { type BuildOutcome, imageSize, imageTagFor, runBuild } from "./build";
import type { BuildLog, BuildLogStore } from "./build-log";
import type { Exec } from "./exec";
import type { GitMirror } from "./git-mirror";
import type { ImageHandoffConfig } from "./image-handoff";
import { resolveCheckoutModuleGraph } from "./module-graph";
import type { PortAllocator } from "./ports";
import { PromotionError, promoteImage } from "./promotion";
import type { DeploymentRunner } from "./queue";
import type { RecoveryPushJob } from "./recovery-push";
import {
  type HealthProbe,
  type HostLock,
  isStreamRelay,
  type RouteManager,
  reapSuperseded,
  runDeployment,
} from "./run";

/**
 * Everything the control plane resolves and the request deliberately does not
 * carry: a queued row that outlives its build cannot leak a credential, and
 * neither can a log line that echoes the request. `noSecrets` stays for tests
 * and for running the pipeline against no control plane at all.
 */
export interface DeploymentSecrets {
  cloneToken: string | null;
  /** One map, applied to the build and to the container alike. */
  env: Record<string, string>;
}

export type SecretsProvider = (
  request: AgentDeploymentRequest,
  signal: AbortSignal,
) => Promise<DeploymentSecrets>;

export const noSecrets: SecretsProvider = async () => ({
  cloneToken: null,
  env: {},
});

/**
 * Where the import graph resolved from the checkout goes. Optional because the
 * pipeline runs against no control plane in tests, and because nothing about a
 * deployment depends on it: it only decides whether a *later* push builds.
 */
export type ModuleGraphReporter = (
  request: AgentDeploymentRequest,
  graph: DeployModuleGraph,
) => Promise<void>;

export interface PipelineOptions {
  exec: Exec;
  logs: BuildLogStore;
  ports: PortAllocator;
  routes: RouteManager;
  buildRoot: string;
  cacheRoot?: string | null;
  buildxBuilder?: string;
  buildkitEndpoint?: string | null;
  serializeBunInstalls?: boolean;
  scopeInstallCopy?: boolean;
  gitMirror?: GitMirror | null;
  /** See `buildInputsKey`; without one images are neither recorded nor promoted. */
  buildInputsKey?: string;
  imageHandoff?: ImageHandoffConfig;
  network: string;
  buildMemoryLimit: string;
  drainMs: number;
  /** How long undoing a failed handover waits for the host mutation lock. */
  restoreLockWaitMs?: number;
  healthPollMs?: number;
  secrets?: SecretsProvider;
  moduleGraph?: ModuleGraphReporter;
  healthProbe?: HealthProbe;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /**
   * Hands the disaster-recovery push to something that outlives this run. The
   * run reports `ready` and returns without waiting for it; see
   * `createRecoveryPushScheduler`. Absent means no archive is pushed.
   */
  scheduleRecoveryPush?: (job: RecoveryPushJob) => void;
  acquireHostMutationLock?: (
    owner: string,
    signal: AbortSignal,
  ) => Promise<() => Promise<void>>;
}

const RESTORE_LOCK_WAIT_MS = 30_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDeploymentRunner(
  options: PipelineOptions,
): DeploymentRunner {
  const secrets = options.secrets ?? noSecrets;
  const now = options.now ?? Date.now;

  const runPromotion = async (
    request: AgentDeploymentRequest,
    promotion: AgentPromotion,
    env: Record<string, string>,
    run: { log: BuildLog; signal: AbortSignal },
  ): Promise<
    Pick<
      BuildOutcome,
      "imageTag" | "builder" | "buildDurationMs" | "imageSizeBytes" | "record"
    >
  > => {
    if (!options.buildInputsKey) {
      throw new PromotionError("this agent cannot promote images");
    }
    for (const value of Object.values(env)) run.log.protect(value);
    const started = now();
    const imageTag = imageTagFor(request);
    await promoteImage({
      promotion,
      request,
      env,
      key: options.buildInputsKey,
      imageTag,
      exec: options.exec,
      ...run,
    });
    return {
      imageTag,
      builder: promotion.record.builder,
      buildDurationMs: now() - started,
      imageSizeBytes: await imageSize(options.exec, imageTag, run.signal),
      record: promotion.record,
    };
  };

  return async (request, context) => {
    const log = await options.logs.open(request.deploymentId);
    let port: number | null = null;
    let recoveryJob: RecoveryPushJob | null = null;
    const owner = `deployment:${request.deploymentId}`;
    // Scoped to the steps that change what the host serves rather than held
    // across the run: the lock is shared with every other deployment and with
    // the root-run DR backup, and health polling and the drain are idle waiting
    // that used to keep both queued behind them.
    const lockUnder =
      (signal: AbortSignal): HostLock =>
      async (operation) => {
        const release = await options.acquireHostMutationLock?.(owner, signal);
        try {
          return await operation();
        } finally {
          await release?.().catch((error: unknown) =>
            log.note(
              `host mutation lock release failed: ${errorMessage(error)}`,
            ),
          );
        }
      };
    const lock = lockUnder(context.signal);

    try {
      // The image tag is reserved on the row before anything builds, and this
      // is load-bearing rather than tidy. Garbage collection protects an image
      // two ways: a running container references it, or a deployment row names
      // it in `imageTag`. Between the build finishing and `docker run` there is
      // neither — and that gap contains the wait for the host mutation lock,
      // which is unbounded. A GC pass landing in it reaps the image the
      // deployment is about to start, and the run fails with "Unable to find
      // image locally" for a tag that was built minutes earlier.
      //
      // `imageTagFor` is pure and is what `runBuild` tags with, so reserving it
      // here names the same image the build will produce.
      await context.report({
        status: "building",
        phase: "cloning",
        imageTag: imageTagFor(request),
      });
      const resolved = await secrets(request, context.signal);

      const build = request.build.promote
        ? await runPromotion(request, request.build.promote, resolved.env, {
            log,
            signal: context.signal,
          })
        : await runBuild({
            request,
            log,
            signal: context.signal,
            exec: options.exec,
            buildRoot: options.buildRoot,
            cacheRoot: options.cacheRoot,
            buildxBuilder: options.buildxBuilder,
            buildkitEndpoint: options.buildkitEndpoint,
            serializeBunInstalls: options.serializeBunInstalls,
            scopeInstallCopy: options.scopeInstallCopy,
            gitMirror: options.gitMirror,
            handoff: options.imageHandoff,
            buildMemoryLimit: request.buildMemoryMb
              ? `${request.buildMemoryMb}m`
              : options.buildMemoryLimit,
            cloneToken: resolved.cloneToken,
            env: resolved.env,
            buildInputsKey: options.buildInputsKey,
            onPhase: (phase) => context.report({ status: "building", phase }),
            onCheckout: options.moduleGraph
              ? async (source) => {
                  const graph = await resolveCheckoutModuleGraph({
                    source,
                    rootDirectory: request.build.rootDirectory ?? "",
                    sha: request.repository.sha,
                    log,
                  });
                  if (graph) await options.moduleGraph?.(request, graph);
                }
              : undefined,
            now: options.now,
          });

      // The image exists; nothing below this line touches the build disk or the
      // builder. Handing the slot back here is what lets the next build start
      // while this one starts a container and waits for it to answer.
      context.releaseBuildSlot();

      port = await options.ports.allocate(request.deploymentId);
      // Repeated on every deploying report rather than written once: each is an
      // idempotent overwrite, and a control plane that missed one still ends up
      // holding the image tag and the port it needs to render the deployment.
      const built = {
        port,
        imageTag: build.imageTag,
        resolvedBuilder: build.builder,
        ...(build.record ? { buildRecord: build.record } : {}),
        imageSizeBytes: build.imageSizeBytes,
        buildDurationMs: build.buildDurationMs,
      };
      const outcome = await runDeployment({
        request,
        builder: build.builder,
        imageTag: build.imageTag,
        port,
        log,
        signal: context.signal,
        exec: options.exec,
        routes: options.routes,
        network: options.network,
        env: resolved.env,
        healthProbe: options.healthProbe,
        healthPollMs: options.healthPollMs,
        sleep: options.sleep,
        now: options.now,
        lock,
        onPhase: (phase) =>
          context.report({ status: "deploying", phase, ...built }),
      });

      const reaped = await reapSuperseded({
        exec: options.exec,
        log,
        targetId: request.targetId,
        kind: request.kind,
        keepDeploymentId: request.deploymentId,
        drainMs: options.drainMs,
        sleep: options.sleep,
        lock,
        routes: isStreamRelay(request) ? undefined : options.routes,
        // The deadline starts when the restore does, not before the drain.
        restoreLock: (operation) =>
          lockUnder(
            AbortSignal.timeout(
              options.restoreLockWaitMs ?? RESTORE_LOCK_WAIT_MS,
            ),
          )(operation),
      });
      for (const entry of reaped)
        options.ports.releaseOwner(entry.deploymentId);

      // `ready` is reported only now, with the new container serving and the one
      // it replaced gone. The control plane runs its side effects on the move
      // into `ready` — superseding the older rows, publishing the slot's stable
      // names — and a `ready` that preceded the reap let it claim the target for
      // a next build while this one was still stopping containers.
      //
      // The phase stays `backing-up`: the row is live but has no recovery image
      // yet, and that phase is what tells the republish job the push is in hand.
      const serving: DeploymentStatusUpdate = {
        ...built,
        imageDigest: null,
        status: "ready",
        phase: "backing-up",
        port: outcome.port,
        containerId: outcome.containerId,
        error: null,
      };
      await context.report(serving);

      // Handed over in `finally`, once this run's log is closed: the push
      // continues the same file, and closing by deployment id would otherwise
      // close its handle instead of ours.
      recoveryJob = { request, localImage: build.imageTag, serving };

      // The queue writes this same update when the runner returns, so a control
      // plane that missed the report above still ends up holding it.
      return serving;
    } catch (error) {
      log.note(`deployment failed: ${errorMessage(error)}`);
      // Only on failure. A ready deployment's container is holding this port,
      // and handing it to the next build would collide at `docker run`.
      if (port !== null) options.ports.release(port);
      throw error;
    } finally {
      await options.logs.close(request.deploymentId).catch(() => {});
      // Not awaited and not part of this run: an upload behind other uploads
      // would hold the run, and its in-flight slot, for as long as they take.
      if (recoveryJob) options.scheduleRecoveryPush?.(recoveryJob);
    }
  };
}
