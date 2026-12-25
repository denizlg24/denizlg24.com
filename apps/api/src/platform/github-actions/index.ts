import { createHash, randomBytes } from "node:crypto";

import {
  type ActivityRecorder,
  type AuthVariables,
  CloudCoreError,
  type Database,
  type RateLimitStore,
  toSafeUser,
  users,
} from "@repo/cloud-core";
import { recordActivity } from "@repo/cloud-core/platform";
import {
  formatResourceId,
  GITHUB_ACCESS_TOKEN_PREFIX,
  GITHUB_ACCESS_TOKEN_TTL_SECONDS,
  GITHUB_RELEASE_APPROVAL_TTL_SECONDS,
  GITHUB_TERRAFORM_WORKFLOW,
  type GithubApprovedPlan,
  type GithubReleaseApprovalResponse,
  type GithubTokenResponse,
  githubApprovedPlanSchema,
  githubDevState,
  githubReleaseApprovalRequestSchema,
  githubTokenRequestSchema,
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
} from "@repo/schemas/platform";
import { and, asc, eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { JWTVerifyGetKey } from "jose";

import { isActiveSuperuser } from "../../auth/better-auth";
import {
  redactBody,
  redactState,
  refuseRequest,
  sentPlainValues,
} from "./authorize";
import {
  githubRemoteKeys,
  refusedApproval,
  refusedClaim,
  verifyGithubToken,
} from "./oidc";
import { githubWorkspace } from "./policy";
import {
  GITHUB_SESSION_PREFIX,
  type GithubPrincipal,
  githubPrincipalSchema,
} from "./principal";
import type { GithubTokenStore } from "./store";

export interface GithubActionsOptions {
  tokens: GithubTokenStore;
  /** Defaults to GitHub's published JWKS. */
  keys?: JWTVerifyGetKey;
}

const CI_CALLERS = new Set(["terraform", "cli"]);

const KIB = 1024;
export const GITHUB_EXCHANGE_MAX_BYTES = 32 * KIB;
const CI_BODY_MAX_BYTES = 256 * KIB;
const CI_STATE_MAX_BYTES = 8 * KIB * KIB;
/** A full apply polling one slow deployment stays well under this. */
const REQUESTS_PER_TOKEN = 600;

export function githubBodyLimit(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (context) =>
      context.json(
        failure("BODY_TOO_LARGE", "The request body is too large"),
        413,
      ),
  });
}

interface Dependencies extends GithubActionsOptions {
  db: Database;
  rateLimitStore: RateLimitStore;
  activity?: Pick<ActivityRecorder, "record">;
  clientIp(context: Context): string;
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function failure(code: string, message: string) {
  return { error: { code, message } } as const;
}

function actorFields(principal: GithubPrincipal) {
  const { repository, runId, profile, workspace } = principal;
  return {
    actorType: "system" as const,
    actorId: `github-actions:${runId}`,
    actorLabel:
      `${repository} ${GITHUB_TERRAFORM_WORKFLOW} run ${runId} (${profile} ${workspace})`.slice(
        0,
        255,
      ),
    metadata: {
      repository,
      workflow: principal.workflow,
      runId,
      runAttempt: principal.runAttempt,
      actor: principal.actor,
      ref: principal.ref,
      sha: principal.sha,
      profile,
      workspace,
    },
  };
}

/** The owner a run acts as where a route needs a user, e.g. a deployment's author. */
async function platformOwner(db: Database) {
  const [owner] = await db
    .select()
    .from(users)
    .where(and(eq(users.role, "superuser"), eq(users.status, "active")))
    .orderBy(asc(users.createdAt))
    .limit(1);
  return owner && (await isActiveSuperuser(db, owner.id)) ? owner : null;
}

/** Answers a refused exchange or approval, and records it. */
function refusal(dependencies: Dependencies, context: Context) {
  return (
    status: 400 | 401 | 403 | 404 | 409 | 503,
    code: string,
    message: string,
    detail?: Record<string, string>,
  ) => {
    dependencies.activity?.record({
      category: "auth",
      action: "github_actions.token_refused",
      severity: "warn",
      actorType: "anonymous",
      method: context.req.method,
      path: context.req.path,
      statusCode: status,
      ip: dependencies.clientIp(context),
      message: code,
      metadata: detail ?? null,
    });
    return context.json(failure(code, message), status);
  };
}

const approvalKey = (runId: string, workspace: string) =>
  `approval:${runId}:${workspace}`;

/** False when the run is already approved for another commit. */
async function pinRunCommit(
  tokens: GithubTokenStore,
  runId: string,
  commitSha: string,
): Promise<boolean> {
  const key = `approved-commit:${runId}`;
  if (
    await tokens.setIfAbsent(
      key,
      commitSha,
      GITHUB_RELEASE_APPROVAL_TTL_SECONDS,
    )
  ) {
    return true;
  }
  return (await tokens.get(key)) === commitSha;
}

async function releaseApproval(
  tokens: GithubTokenStore,
  runId: string,
  workspace: string,
): Promise<GithubApprovedPlan | null> {
  const stored = await tokens.get(approvalKey(runId, workspace));
  return stored === null
    ? null
    : githubApprovedPlanSchema.parse(JSON.parse(stored));
}

/**
 * Records which plans a run may apply. Only the job behind the protected
 * release environment gets past the claims, so a run no one approved has no
 * record, and an approved run has one for each workspace its approver saw.
 */
export function githubReleaseApproval(
  dependencies: Dependencies,
): (context: Context) => Promise<Response> {
  const { tokens, activity } = dependencies;
  const keys = dependencies.keys ?? githubRemoteKeys();

  return async (context) => {
    context.header("Cache-Control", "no-store");
    const refuse = refusal(dependencies, context);
    const request = githubReleaseApprovalRequestSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!request.success) {
      return refuse(400, "INVALID_INPUT", "Invalid approval request");
    }
    const { token, plans } = request.data;
    const verified = await verifyGithubToken(token, keys);
    if (!verified.ok) {
      return verified.reason === "keys_unavailable"
        ? refuse(503, "OIDC_KEYS_UNAVAILABLE", "GitHub's keys are unavailable")
        : refuse(401, "INVALID_OIDC_TOKEN", "Invalid GitHub OIDC token");
    }
    const { claims } = verified;
    const broken = refusedApproval(claims);
    if (broken) {
      return refuse(
        403,
        "GITHUB_CLAIMS_REFUSED",
        "This job may not approve a release",
        { claim: broken, runId: claims.run_id },
      );
    }
    if (plans.some(({ workspace }) => !githubWorkspace(workspace))) {
      return refuse(404, "UNKNOWN_WORKSPACE", "No such workspace");
    }
    if (new Set(plans.map((plan) => plan.workspace)).size !== plans.length) {
      return refuse(400, "INVALID_INPUT", "A workspace is named twice");
    }
    const unused = await tokens.setIfAbsent(
      `jti:${digest(claims.jti)}`,
      "1",
      verified.expiresInSeconds,
    );
    if (!unused) {
      return refuse(
        409,
        "OIDC_TOKEN_REPLAYED",
        "This OIDC token was already exchanged",
        { runId: claims.run_id },
      );
    }
    const expiresAt = Date.now() + GITHUB_RELEASE_APPROVAL_TTL_SECONDS * 1000;
    // A run releases one commit. It is pinned before any plan is recorded, so a
    // refused request leaves none of its plans approved.
    const [commitSha, ...others] = new Set(plans.map((plan) => plan.commitSha));
    if (!commitSha) return refuse(400, "INVALID_INPUT", "No plan was named");
    const mixed = others.length > 0;
    if (mixed || !(await pinRunCommit(tokens, claims.run_id, commitSha))) {
      return refuse(
        409,
        "APPROVAL_CONFLICT",
        mixed
          ? "A run releases one commit"
          : "This run was already approved for another commit",
        { runId: claims.run_id },
      );
    }
    // A re-run approves again under the same run id; what it approved stands.
    for (const plan of plans) {
      await tokens.setIfAbsent(
        approvalKey(claims.run_id, plan.workspace),
        JSON.stringify(plan),
        GITHUB_RELEASE_APPROVAL_TTL_SECONDS,
      );
    }
    activity?.record({
      category: "auth",
      action: "github_actions.release_approved",
      severity: "info",
      actorType: "system",
      actorId: `github-actions:${claims.run_id}`,
      actorLabel:
        `${claims.repository} ${GITHUB_TERRAFORM_WORKFLOW} run ${claims.run_id}`.slice(
          0,
          255,
        ),
      method: context.req.method,
      path: context.req.path,
      statusCode: 200,
      ip: dependencies.clientIp(context),
      metadata: {
        runId: claims.run_id,
        runAttempt: claims.run_attempt,
        actor: claims.actor,
        plans,
      },
    });
    const response: GithubReleaseApprovalResponse = {
      runId: claims.run_id,
      workspaces: plans.map(({ workspace }) => workspace),
      expiresAt: new Date(expiresAt).toISOString(),
    };
    return context.json(response, 200);
  };
}

export function githubTokenExchange(
  dependencies: Dependencies,
): (context: Context) => Promise<Response> {
  const { db, tokens, activity } = dependencies;
  const keys = dependencies.keys ?? githubRemoteKeys();

  return async (context) => {
    context.header("Cache-Control", "no-store");
    const refuse = refusal(dependencies, context);

    const request = githubTokenRequestSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!request.success) {
      return refuse(400, "INVALID_INPUT", "Invalid token request");
    }
    const { profile, token } = request.data;
    const verified = await verifyGithubToken(token, keys);
    if (!verified.ok) {
      return verified.reason === "keys_unavailable"
        ? refuse(503, "OIDC_KEYS_UNAVAILABLE", "GitHub's keys are unavailable")
        : refuse(401, "INVALID_OIDC_TOKEN", "Invalid GitHub OIDC token");
    }
    const { claims } = verified;
    const approval =
      profile === "apply" && claims.environment === undefined
        ? await releaseApproval(tokens, claims.run_id, request.data.workspace)
        : null;
    const broken = refusedClaim(
      claims,
      profile,
      request.data.workspace,
      approval !== null,
    );
    if (broken) {
      return refuse(
        403,
        "GITHUB_CLAIMS_REFUSED",
        `This run may not take a ${profile} token`,
        { claim: broken, runId: claims.run_id },
      );
    }
    const workspace = githubWorkspace(request.data.workspace);
    if (!workspace) {
      return refuse(404, "UNKNOWN_WORKSPACE", "No such workspace");
    }
    const unused = await tokens.setIfAbsent(
      `jti:${digest(claims.jti)}`,
      "1",
      verified.expiresInSeconds,
    );
    if (!unused) {
      return refuse(
        409,
        "OIDC_TOKEN_REPLAYED",
        "This OIDC token was already exchanged",
        { runId: claims.run_id },
      );
    }

    const expiresAt = Date.now() + GITHUB_ACCESS_TOKEN_TTL_SECONDS * 1000;
    const principal: GithubPrincipal = {
      profile,
      workspace: workspace.workspace,
      repository: claims.repository,
      workflow: claims.workflow_ref,
      runId: claims.run_id,
      runAttempt: claims.run_attempt,
      actor: claims.actor,
      ref: claims.ref,
      sha: claims.sha,
      ...(approval ? { approvedCommit: approval.commitSha } : {}),
      expiresAt,
    };
    const accessToken = `${GITHUB_ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    await tokens.setIfAbsent(
      `token:${digest(accessToken)}`,
      JSON.stringify(principal),
      GITHUB_ACCESS_TOKEN_TTL_SECONDS,
    );

    const site = formatResourceId({
      group: workspace.group,
      type: "Deniz.Web/sites",
      names: [workspace.site],
    });
    activity?.record({
      category: "auth",
      action: "github_actions.token_issued",
      ...actorFields(principal),
      method: context.req.method,
      path: context.req.path,
      statusCode: 200,
      ip: dependencies.clientIp(context),
      targetType: "platform_site",
      targetId: site,
    });
    await recordActivity(db, {
      caller: "terraform",
      action: `githubActions/${profile}/run/${claims.run_id}.${claims.run_attempt}`,
      resourceId: site,
      group: workspace.group,
      beforeEtag: null,
      afterEtag: null,
      operationId: null,
    });

    const response: GithubTokenResponse = {
      accessToken,
      tokenType: "Bearer",
      expiresIn: GITHUB_ACCESS_TOKEN_TTL_SECONDS,
      expiresAt: new Date(expiresAt).toISOString(),
      profile,
      workspace: workspace.workspace,
      site,
      stateAddress: `${PLATFORM_API_PREFIX}/tfstate/${
        profile === "dev"
          ? githubDevState(workspace.workspace)
          : workspace.workspace
      }`,
    };
    return context.json(response, 200);
  };
}

async function resolvePrincipal(
  tokens: GithubTokenStore,
  secret: string,
): Promise<GithubPrincipal | null> {
  const stored = await tokens.get(`token:${digest(secret)}`);
  if (stored === null) return null;
  const principal = githubPrincipalSchema.parse(JSON.parse(stored));
  return principal.expiresAt > Date.now() ? principal : null;
}

/**
 * Authenticates and authorises a `dzg_` bearer in one step, so no request of
 * one reaches a route the allowlist has not named.
 */
export function githubTokenGuard(
  dependencies: Dependencies,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  const { db, tokens, activity } = dependencies;

  return async (context, next) => {
    const authorization = context.req.header("Authorization") ?? "";
    const secret = /^Bearer\s+(\S+)$/i.exec(authorization.trim())?.[1];
    if (!secret?.startsWith(GITHUB_ACCESS_TOKEN_PREFIX)) return next();

    const principal = await resolvePrincipal(tokens, secret);
    const workspace = principal && githubWorkspace(principal.workspace);
    const owner = workspace ? await platformOwner(db) : null;
    if (!principal || !workspace || !owner) {
      return context.json(
        failure("INVALID_ACCESS_TOKEN", "Invalid access token"),
        401,
      );
    }

    const isState = context.req.path.startsWith(
      `${PLATFORM_API_PREFIX}/tfstate/`,
    );
    const record = (status: number) => {
      if (context.req.method === "GET" && status < 400 && !isState) return;
      activity?.record({
        category: "admin",
        action: "github_actions.request",
        severity: status >= 400 ? "warn" : "info",
        ...actorFields(principal),
        method: context.req.method,
        path: context.req.path,
        statusCode: status,
        ip: dependencies.clientIp(context),
      });
    };

    const budget = await dependencies.rateLimitStore.consume(
      `github-token:${digest(secret)}`,
      REQUESTS_PER_TOKEN,
      GITHUB_ACCESS_TOKEN_TTL_SECONDS * 1000,
    );
    if (!budget.allowed) {
      record(429);
      context.header(
        "Retry-After",
        String(Math.ceil(budget.retryAfterMs / 1000)),
      );
      return context.json(
        failure("RATE_LIMITED", "This token has made too many requests"),
        429,
      );
    }
    // Read before any check looks at the body; `next` is a no-op so that a
    // refusal below keeps its own response.
    const tooLarge = await githubBodyLimit(
      isState && !/\/(un)?lock$/.test(context.req.path)
        ? CI_STATE_MAX_BYTES
        : CI_BODY_MAX_BYTES,
    )(context, async () => {});
    if (tooLarge) {
      record(413);
      return tooLarge;
    }

    const caller = context.req.header(PLATFORM_CALLER_HEADER);
    let refusal: Awaited<ReturnType<typeof refuseRequest>>;
    try {
      refusal =
        caller !== undefined && !CI_CALLERS.has(caller)
          ? {
              code: "GITHUB_TOKEN_FORBIDDEN",
              message: "A CI token cannot name another caller",
            }
          : await refuseRequest({ context, db, principal, workspace });
    } catch (error) {
      if (!(error instanceof CloudCoreError)) throw error;
      record(error.status);
      return context.json(failure(error.code, error.message), error.status);
    }
    if (refusal) {
      record(403);
      return context.json(failure(refusal.code, refusal.message), 403);
    }

    context.set("githubActions", principal);
    context.set("user", {
      ...toSafeUser(owner),
      status: "active",
      totpEnabled: true,
    });
    context.set("sessionId", `${GITHUB_SESSION_PREFIX}${principal.runId}`);
    context.set("machineClientId", undefined);
    context.set("project", undefined);
    context.set("scopes", undefined);
    await next();
    record(context.res.status);

    const type = context.res.headers.get("content-type") ?? "";
    if (!type.includes("application/json")) return;
    const readsState = isState && context.req.method === "GET";
    if (isState && !(readsState && context.res.status === 200)) return;
    const body: unknown = await context.res.clone().json();
    // State keeps its bytes unless something in it has to be withheld.
    const redacted = readsState
      ? redactState(body)
      : redactBody(body, await sentPlainValues(context));
    if (redacted === null) return;
    const headers = new Headers(context.res.headers);
    headers.delete("content-length");
    const { status } = context.res;
    // Cleared first, or Hono copies the old headers back over these.
    context.res = undefined;
    context.res = new Response(JSON.stringify(redacted), { status, headers });
  };
}
