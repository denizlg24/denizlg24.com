import {
  GITHUB_OIDC_AUDIENCE,
  GITHUB_OIDC_ISSUER,
  GITHUB_RELEASE_ENVIRONMENT,
  GITHUB_TERRAFORM_WORKFLOW,
  type GithubTokenProfile,
  githubApplyEnvironment,
} from "@repo/schemas/platform";
import {
  createRemoteJWKSet,
  errors,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from "jose";
import { z } from "zod";

import { TRUSTED_REPOSITORY_ID, TRUSTED_REPOSITORY_OWNER_ID } from "./policy";

const CLOCK_SKEW_SECONDS = 30;
const MAX_TOKEN_AGE_SECONDS = 10 * 60;
const MAIN_REF = "refs/heads/main";
const PULL_REQUEST_REF = /^refs\/pull\/[1-9]\d*\/merge$/;
const PLAN_MAIN_EVENTS = new Set(["push", "workflow_dispatch", "schedule"]);
const APPLY_EVENTS = new Set(["push", "workflow_dispatch"]);

const claim = z.string().min(1).max(512);

export const githubClaimsSchema = z.object({
  aud: z.literal(GITHUB_OIDC_AUDIENCE),
  jti: claim,
  sub: claim,
  exp: z.number(),
  iat: z.number(),
  nbf: z.number(),
  repository: claim,
  repository_id: claim,
  repository_owner_id: claim,
  workflow_ref: claim,
  job_workflow_ref: claim,
  event_name: claim,
  ref: claim,
  sha: claim,
  run_id: z.string().regex(/^\d{1,20}$/),
  run_attempt: z.string().regex(/^\d{1,6}$/),
  actor: claim,
  environment: z.string().max(512).optional(),
});
export type GithubClaims = z.infer<typeof githubClaimsSchema>;

export function githubRemoteKeys(): JWTVerifyGetKey {
  return createRemoteJWKSet(new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`));
}

export type OidcVerification =
  | { ok: true; claims: GithubClaims; expiresInSeconds: number }
  | { ok: false; reason: "invalid" | "keys_unavailable" };

export async function verifyGithubToken(
  token: string,
  keys: JWTVerifyGetKey,
): Promise<OidcVerification> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: GITHUB_OIDC_ISSUER,
      audience: GITHUB_OIDC_AUDIENCE,
      algorithms: ["RS256"],
      clockTolerance: CLOCK_SKEW_SECONDS,
      maxTokenAge: MAX_TOKEN_AGE_SECONDS,
      requiredClaims: ["exp", "nbf", "iat", "jti"],
    }));
  } catch (error) {
    const unavailable =
      !(error instanceof errors.JOSEError) ||
      error instanceof errors.JWKSTimeout ||
      error instanceof errors.JWKSInvalid ||
      error.code === "ERR_JOSE_GENERIC";
    return { ok: false, reason: unavailable ? "keys_unavailable" : "invalid" };
  }
  const claims = githubClaimsSchema.safeParse(payload);
  if (!claims.success) return { ok: false, reason: "invalid" };
  return {
    ok: true,
    claims: claims.data,
    expiresInSeconds: Math.max(
      1,
      Math.ceil(claims.data.exp - Date.now() / 1000) + CLOCK_SKEW_SECONDS,
    ),
  };
}

function refusedOrigin(claims: GithubClaims): string | null {
  if (claims.repository_id !== TRUSTED_REPOSITORY_ID) return "repository_id";
  if (claims.repository_owner_id !== TRUSTED_REPOSITORY_OWNER_ID) {
    return "repository_owner_id";
  }
  const workflow = `${claims.repository}/${GITHUB_TERRAFORM_WORKFLOW}@${claims.ref}`;
  if (claims.workflow_ref !== workflow) return "workflow_ref";
  if (claims.job_workflow_ref !== workflow) return "job_workflow_ref";
  return null;
}

function refusedMainRun(claims: GithubClaims): string | null {
  if (!APPLY_EVENTS.has(claims.event_name)) return "event_name";
  return claims.ref === MAIN_REF ? null : "ref";
}

/** What keeps the claims from approving their run's plans, or null. */
export function refusedApproval(claims: GithubClaims): string | null {
  return (
    refusedOrigin(claims) ??
    refusedMainRun(claims) ??
    (claims.environment === GITHUB_RELEASE_ENVIRONMENT ? null : "environment")
  );
}

/**
 * The first rule the claims break, or null. A fork cannot be told apart by any
 * claim; GitHub withholds `id-token: write` from fork pull requests.
 *
 * `approved` is whether this run's release approval names the workspace, which
 * stands in for the workspace's own protected environment.
 */
export function refusedClaim(
  claims: GithubClaims,
  profile: GithubTokenProfile,
  workspace: string,
  approved = false,
): string | null {
  const origin = refusedOrigin(claims);
  if (origin) return origin;

  if (profile === "dev") return refusedMainRun(claims);
  if (profile === "apply") {
    const run = refusedMainRun(claims);
    if (run) return run;
    return claims.environment === githubApplyEnvironment(workspace) ||
      (claims.environment === undefined && approved)
      ? null
      : "environment";
  }
  if (claims.event_name === "pull_request") {
    return PULL_REQUEST_REF.test(claims.ref) ? null : "ref";
  }
  if (!PLAN_MAIN_EVENTS.has(claims.event_name)) return "event_name";
  return claims.ref === MAIN_REF ? null : "ref";
}
