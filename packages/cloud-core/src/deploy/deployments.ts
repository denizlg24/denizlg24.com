import {
  type AgentDeploymentRequest,
  type AgentPromotion,
  DEFAULT_HEALTH_TIMEOUT_MS,
  type DeploymentBuildSpec,
  type DeploymentKind,
  type DeploymentPhase,
  type DeploymentStatus,
  type DeploymentStatusUpdate,
  isDeployRuntimeVersion,
  isTerminalDeploymentStatus,
  MAX_HEALTH_TIMEOUT_MS,
  MIN_HEALTH_TIMEOUT_MS,
} from "@repo/schemas/cloud";
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";

import type { Database } from "../db";
import {
  type DeploymentRow,
  type DeployTargetRow,
  deploymentImages,
  deployments,
} from "../db/schema";

/**
 * `FOR UPDATE SKIP LOCKED` on the control plane rather than a lock the agent
 * holds: the row is flipped to `building` in the same statement that claims
 * it, so a crash between the claim and the first status report leaves a row
 * the interrupted sweep reclaims — not one two agents both build.
 *
 * One deployment per target at a time, which only started mattering when the
 * agent gained more than one build slot. Three things in the pipeline are keyed
 * by target or project rather than by deployment, and all three break if two
 * runs for the same target overlap: `reapSuperseded` stops every production
 * container for the target except its own, so whichever finishes last wins
 * regardless of which is newer; both builds move `forge/<slug>:latest`, leaving
 * the loser's image untagged the moment it is written; and the BuildKit cache
 * mounts are `id=<targetId>-…`, so the two contend for the same store.
 *
 * "Active" is any in-flight phase, not only the two statuses: a row that says
 * `ready` while it is still starting or routing is not finished, and letting the
 * next build claim past it is how two runs ended up reaping each other's
 * containers. `backing-up` is the one phase that does not block — the container
 * is serving and the push behind it touches nothing the next build uses.
 *
 * Different targets still run in parallel, which is the case the extra slots
 * exist for — a monorepo push queues one deployment per project.
 */
export async function claimQueuedDeployment(
  db: Database,
): Promise<DeploymentRow | null> {
  const claimed = await db.execute(sql<{ id: string }>`
    WITH claimed AS (
      SELECT queued.id FROM ${deployments} AS queued
      WHERE queued.status = 'queued'
        AND NOT EXISTS (
          SELECT 1 FROM ${deployments} AS active
          WHERE active.target_id = queued.target_id
            AND (
              active.status IN ('building', 'deploying')
              OR (
                active.status = 'ready'
                AND active.phase IN
                  ('cloning', 'building', 'starting', 'health-check', 'routing')
              )
            )
        )
      ORDER BY queued.created_at
      FOR UPDATE OF queued SKIP LOCKED
      LIMIT 1
    )
    UPDATE ${deployments}
    SET status = 'building',
        phase = 'cloning',
        started_at = now(),
        heartbeat_at = now()
    FROM claimed
    WHERE ${deployments.id} = claimed.id
    RETURNING ${deployments.id}
  `);
  // `execute` hands back untyped driver rows; the RETURNING clause above is
  // what makes this shape true.
  const [claimedRow] = Array.from(claimed) as { id: string }[];
  const id = claimedRow?.id;
  if (!id) return null;
  const [row] = await db
    .select()
    .from(deployments)
    .where(eq(deployments.id, id));
  return row ?? null;
}

/**
 * The build spec a target's own columns describe, with no preset resolved into
 * it. Used only for deployments queued before the spec was frozen on the row —
 * every new one carries what the resolver produced at enqueue.
 */
export function buildSpecFromTarget(
  target: DeployTargetRow,
): DeploymentBuildSpec {
  return {
    builder: target.builder,
    ...(target.rootDirectory ? { rootDirectory: target.rootDirectory } : {}),
    ...(target.dockerfilePath ? { dockerfilePath: target.dockerfilePath } : {}),
    ...(target.installCommand ? { installCommand: target.installCommand } : {}),
    ...(target.buildCommand ? { buildCommand: target.buildCommand } : {}),
    ...(target.startCommand ? { startCommand: target.startCommand } : {}),
    ...(target.runtime ? { runtime: target.runtime } : {}),
    ...(isDeployRuntimeVersion(target.runtime, target.runtimeVersion)
      ? { runtimeVersion: target.runtimeVersion }
      : {}),
  };
}

/**
 * A column outside the schema's range would make the agent refuse the whole
 * request, so a bad row degrades to the nearest valid deadline instead of a
 * deployment that can never be claimed.
 */
export function healthTimeoutFor(target: DeployTargetRow): number {
  const value = target.healthTimeoutMs;
  if (!Number.isFinite(value)) return DEFAULT_HEALTH_TIMEOUT_MS;
  return Math.min(
    MAX_HEALTH_TIMEOUT_MS,
    Math.max(MIN_HEALTH_TIMEOUT_MS, Math.trunc(value)),
  );
}

/**
 * How long the control plane waits on the agent to recreate a container: the
 * agent stops the old one, starts the new one and gates it on the health
 * deadline, and may then have to bring the old one back.
 */
export function applyEnvTimeoutMs(healthTimeoutMs: number): number {
  return healthTimeoutMs + 60_000;
}

export function toAgentRequest(input: {
  deployment: DeploymentRow;
  target: DeployTargetRow;
  projectSlug: string;
}): AgentDeploymentRequest {
  const { deployment, target } = input;
  return {
    deploymentId: deployment.id,
    targetId: target.id,
    projectSlug: input.projectSlug,
    kind: deployment.kind,
    hostname: deployment.hostname,
    repository: {
      owner: target.repoOwner,
      name: target.repoName,
      ref: deployment.gitRef,
      sha: deployment.gitSha,
    },
    // What the row was queued with, not what the target says now: editing a
    // target must not change a build that is already in the queue.
    build: deployment.buildSpec ?? buildSpecFromTarget(target),
    runtime: {
      healthPath: target.healthPath,
      // Frozen on the deployment at enqueue. Target settings edited while the
      // row waits in the queue cannot change what was admitted.
      memoryLimitMb: deployment.memoryCeilingMb,
      memoryReservationMb: deployment.memoryReservationMb,
      cpuLimit: Number(target.cpuLimit),
    },
    timeouts: { healthMs: healthTimeoutFor(target) },
    buildMemoryMb: target.buildMemoryMb ?? null,
  };
}

/**
 * Phases in which a run is still starting its container. A `ready` row in one of
 * them is not finished; `backing-up` is the one phase that is, because the
 * container is serving and only the archive push is outstanding. The claim
 * query's SQL lists the same five.
 */
export const IN_FLIGHT_PHASES: readonly DeploymentPhase[] = [
  "cloning",
  "building",
  "starting",
  "health-check",
  "routing",
];

export interface DeploymentStatusWrite {
  row: DeploymentRow;
  /** What the row said before this write; the transition is `previousStatus` → `row.status`. */
  previousStatus: DeploymentStatus;
  /**
   * False when the write was a stale report for a row that already finished
   * (a heartbeat or a late `ready` landing after the row was superseded,
   * cancelled or interrupted). Nothing was changed and no side effect is owed.
   */
  applied: boolean;
}

/**
 * A report that would pull a finished row back to life. The agent heartbeats
 * its in-memory status every 30 s and a recovery push reports `ready` minutes
 * after the run ended, so either can arrive after the control plane retired the
 * row; honouring it resurrected superseded releases as a second live one.
 * A terminal report on a terminal row is still honoured — `failed` after
 * `ready` is how a container that cannot be kept gets torn down.
 */
function revivesFinishedRow(
  previous: DeploymentStatus,
  next: DeploymentStatus,
): boolean {
  return (
    previous !== next &&
    isTerminalDeploymentStatus(previous) &&
    (next === "ready" || !isTerminalDeploymentStatus(next))
  );
}

/**
 * Every status write refreshes `heartbeatAt`, which is what keeps the
 * interrupted sweep off a build that is simply slow. A terminal status also
 * closes the run out; `ready` is the only one that sets `readyAt`, and only on
 * the write that moves the row into it — the agent repeats `ready` as a
 * heartbeat and again when the recovery digest lands, and neither is a new
 * release.
 *
 * The previous status is read under a row lock so concurrent writes for one
 * deployment (heartbeat against terminal report) agree on which of them made
 * the transition.
 */
export async function recordDeploymentStatusWrite(
  db: Database,
  deploymentId: string,
  update: DeploymentStatusUpdate,
): Promise<DeploymentStatusWrite | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(deployments)
      .where(eq(deployments.id, deploymentId))
      .for("update");
    if (!current) return null;
    if (revivesFinishedRow(current.status, update.status)) {
      return { row: current, previousStatus: current.status, applied: false };
    }
    const now = new Date();
    const terminal = isTerminalDeploymentStatus(update.status);
    const [row] = await tx
      .update(deployments)
      .set({
        status: update.status,
        phase: update.phase ?? null,
        heartbeatAt: now,
        ...(update.port === undefined ? {} : { port: update.port }),
        ...(update.imageTag === undefined ? {} : { imageTag: update.imageTag }),
        ...(update.imageDigest === undefined
          ? {}
          : { imageDigest: update.imageDigest }),
        ...(update.resolvedBuilder === undefined
          ? {}
          : { resolvedBuilder: update.resolvedBuilder }),
        ...(update.containerId === undefined
          ? {}
          : { containerId: update.containerId }),
        ...(update.imageSizeBytes === undefined
          ? {}
          : { imageSizeBytes: update.imageSizeBytes }),
        ...(update.buildDurationMs === undefined
          ? {}
          : { buildDurationMs: update.buildDurationMs }),
        ...(update.error === undefined ? {} : { error: update.error }),
        ...(update.status === "ready" && current.status !== "ready"
          ? { readyAt: now }
          : {}),
        ...(terminal && update.status !== "ready" ? { stoppedAt: now } : {}),
      })
      .where(eq(deployments.id, deploymentId))
      .returning();
    if (!row) return null;
    if (update.buildRecord) {
      await tx
        .insert(deploymentImages)
        .values({ deploymentId, record: update.buildRecord })
        .onConflictDoUpdate({
          target: deploymentImages.deploymentId,
          set: { record: update.buildRecord },
        });
    }
    return { row, previousStatus: current.status, applied: true };
  });
}

export async function recordDeploymentStatus(
  db: Database,
  deploymentId: string,
  update: DeploymentStatusUpdate,
): Promise<DeploymentRow | null> {
  return (
    (await recordDeploymentStatusWrite(db, deploymentId, update))?.row ?? null
  );
}

/**
 * What a newer release can retire. `queued` is deliberately absent: a queued
 * row is a commit that has not run yet, and a release going ready is not a
 * reason to discard it — it is the next one to build.
 */
const SUPERSEDABLE_STATUSES: readonly DeploymentStatus[] = [
  "building",
  "deploying",
  "ready",
];

/**
 * Pushing five times in a minute must produce one build, not five. Keyed on the
 * ref rather than the hostname the plan names: a preview hostname carries a
 * random suffix, so two pushes to one branch never share one and a hostname
 * match would supersede nothing.
 *
 * Only `queued` rows are taken. A build already running has a container and a
 * log someone may be watching; `supersedeOlderDeployments` retires it when the
 * newer one goes ready.
 *
 * The whole row comes back rather than the four fields the caller strictly
 * needs, because these two functions are the one path to a terminal status that
 * does not go through `recordDeploymentStatus` — so everything the status route
 * does afterwards has to be done here instead, from releasing the DNS record to
 * closing out the check run on the commit.
 */
export async function supersedeQueuedDeployments(
  db: Database,
  input: { targetId: string; gitRef: string; kind: DeploymentKind },
): Promise<DeploymentRow[]> {
  return db
    .update(deployments)
    .set({
      status: "superseded",
      stoppedAt: new Date(),
      phase: null,
      error: "A newer commit was pushed before this build started",
    })
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        eq(deployments.gitRef, input.gitRef),
        eq(deployments.kind, input.kind),
        eq(deployments.status, "queued"),
      ),
    )
    .returning();
}

/**
 * A pull request on a branch of the same repository fires `push` *and*
 * `pull_request synchronize` for one commit. Both resolve to the same target,
 * kind and SHA, so the second one finds the first here and enqueues nothing —
 * which is cheaper and less confusing than building twice and superseding.
 *
 * Every status but one counts, not just the in-flight ones. Matching only what
 * was still running lost the race whenever the first build finished inside the
 * seconds between the two events — a fast target then built the same commit
 * twice — and it also re-queued a build the owner had just cancelled, because a
 * cancelled row looked like no row at all.
 *
 * `superseded` is the exception, and it is the only status that describes a
 * build that never happened: a newer commit replaced it before it started. A
 * SHA coming back after that — a revert of a force-push, a branch reset — is a
 * commit nothing has built yet, so it is not a duplicate of anything.
 *
 * `failed`, `cancelled` and `interrupted` all deduplicate. A redelivered
 * webhook is not a request to try again; `POST /deployments/:id/retry` is.
 */
const SUPERSEDED: DeploymentStatus = "superseded";

/**
 * Omitting `kind` asks "has this commit been built at all", which is what the
 * create-deployment dialog needs — it reports a previous build before the owner
 * has chosen anything, and a preview of this commit is just as much a reason to
 * say so as a production one.
 */
export async function findDeploymentForSha(
  db: Database,
  input: { targetId: string; sha: string; kind?: DeploymentKind },
): Promise<DeploymentRow | null> {
  const kind = input.kind;
  const [row] = await db
    .select()
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        eq(deployments.gitSha, input.sha),
        ...(kind ? [eq(deployments.kind, kind)] : []),
        ne(deployments.status, SUPERSEDED),
      ),
    )
    // Newest first: a retried commit has several rows, and the one a caller
    // wants to attach a pull request number to is the current attempt.
    .orderBy(desc(deployments.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Every preview built for a branch, for teardown when that branch goes away.
 *
 * Matching on the branch is what makes this work at all. A preview built from a
 * `push` carries `prNumber: null` — the number is only backfilled when the
 * `pull_request` event happens to arrive while that build is still in flight,
 * which in practice only Dependabot achieves because it opens the PR and pushes
 * at the same moment. Every preview of a hand-pushed branch therefore had a null
 * number, and a teardown keyed on the number alone matched nothing and left the
 * containers running for good.
 *
 * The number is still accepted, because a PR retargeted onto a new head branch
 * leaves rows under the old ref that only the number still reaches.
 *
 * Restricted to previews. The branch is attacker-adjacent input — a fork PR
 * names its own head ref — and without the filter a head branch named the same
 * as a production branch would tear down the live site. A custom environment is
 * excluded for the same reason and one more: an environment is a slot, not a
 * branch, so deleting the branch that fed it should leave the last build
 * serving rather than empty a staging box nobody asked to empty.
 */
export async function branchPreviewDeployments(
  db: Database,
  input: { targetId: string; gitRef: string; prNumber?: number | null },
): Promise<DeploymentRow[]> {
  const matchesBranch = eq(deployments.gitRef, input.gitRef);
  return db
    .select()
    .from(deployments)
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        eq(deployments.kind, "preview"),
        typeof input.prNumber === "number"
          ? or(matchesBranch, eq(deployments.prNumber, input.prNumber))
          : matchesBranch,
      ),
    );
}

/**
 * Attaches a pull request number to the non-production builds already made for
 * its head branch. Runs on every `pull_request` event rather than only while a
 * build is in flight, so a branch pushed before its PR existed still gets the
 * number the PR comment and GitHub's environment inactivation both need.
 *
 * Environments are included: a branch rule can put a pull request's head branch
 * into staging, and that build is exactly the one whose URL the PR comment
 * should be showing. Production is excluded for the reason the branch teardown
 * gives — the head ref is attacker-adjacent input, and a fork PR naming the
 * production branch as its head must not reach production's rows.
 */
export async function backfillPullRequestNumber(
  db: Database,
  input: { targetId: string; gitRef: string; prNumber: number },
): Promise<void> {
  await db
    .update(deployments)
    .set({ prNumber: input.prNumber })
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        ne(deployments.kind, "production"),
        eq(deployments.gitRef, input.gitRef),
        isNull(deployments.prNumber),
      ),
    );
}

/**
 * Called when a deployment goes ready. The agent has already reaped the
 * containers those rows named; this is the database catching up, and it is
 * what stops the UI showing two live production deployments.
 *
 * Only rows created strictly before the keeper are retired. Claims are per
 * target and ordered by `created_at`, so a newer row is a commit pushed after
 * this one began — retiring it threw away work (seven newer commits were lost
 * to this in production) and left the target on an older release. A promote
 * passes `onlyOlder: false` because it makes an arbitrary, possibly older, ready
 * deployment the live one; it then retires only other `ready` rows, never one
 * that is still building and will supersede the promoted one when it lands.
 *
 * The environment is part of the slot, not decoration. Without it every custom
 * environment shares one `kind`, so staging going ready would supersede the live
 * `qa` deployment and mark a container that is still serving as replaced.
 */
export async function supersedeOlderDeployments(
  db: Database,
  input: {
    targetId: string;
    kind: DeploymentKind;
    environmentId?: string | null;
    keepDeploymentId: string;
    onlyOlder?: boolean;
  },
): Promise<DeploymentRow[]> {
  const environmentId = input.environmentId ?? null;
  const onlyOlder = input.onlyOlder ?? true;
  const statuses: DeploymentStatus[] = onlyOlder
    ? [...SUPERSEDABLE_STATUSES]
    : ["ready"];
  return db
    .update(deployments)
    .set({ status: "superseded", stoppedAt: new Date(), phase: null })
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        eq(deployments.kind, input.kind),
        environmentId === null
          ? isNull(deployments.environmentId)
          : eq(deployments.environmentId, environmentId),
        ne(deployments.id, input.keepDeploymentId),
        inArray(deployments.status, statuses),
        ...(onlyOlder
          ? [
              lt(
                deployments.createdAt,
                sql`(SELECT created_at FROM ${deployments} AS keeper WHERE keeper.id = ${input.keepDeploymentId})`,
              ),
            ]
          : []),
      ),
    )
    .returning();
}

/**
 * The image an environment built from `sha`, or null. It must have passed its
 * health check; a newer deployment having replaced it since does not matter.
 */
export async function findPromotableImage(
  db: Pick<Database, "select">,
  input: { targetId: string; environmentId: string; sha: string },
): Promise<AgentPromotion | null> {
  const [row] = await db
    .select({
      id: deployments.id,
      imageTag: deployments.imageTag,
      record: deploymentImages.record,
    })
    .from(deployments)
    .innerJoin(
      deploymentImages,
      eq(deploymentImages.deploymentId, deployments.id),
    )
    .where(
      and(
        eq(deployments.targetId, input.targetId),
        eq(deployments.environmentId, input.environmentId),
        eq(deployments.gitSha, input.sha),
        inArray(deployments.status, ["ready", "superseded"]),
        isNotNull(deployments.readyAt),
      ),
    )
    .orderBy(desc(deployments.createdAt))
    .limit(1);
  if (!row) return null;
  return {
    deploymentId: row.id,
    reference: row.imageTag?.includes("@sha256:") ? row.imageTag : null,
    record: row.record,
  };
}
