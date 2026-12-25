import { z } from "zod";

import { groupNameSchema, platformDateTimeSchema } from "./common";
import { resourceIdSchema } from "./resource-id";

/**
 * GitHub Actions exchanges its OIDC token for a short-lived platform token.
 *
 * 1. In the workflow (`permissions: id-token: write`) request an OIDC token
 *    with `audience=GITHUB_OIDC_AUDIENCE`. Each one can be exchanged once, so
 *    request a fresh one for every exchange.
 * 2. `POST {api}/platform/v1/auth/github` with a `githubTokenRequest` JSON
 *    body and no Authorization header. 200 answers a `githubTokenResponse`.
 * 3. Send `Authorization: Bearer <accessToken>` to `/platform/v1`, including
 *    the state backend at `stateAddress` (backend `headers`, no Basic auth).
 *    `x-platform-caller` must be absent, `terraform` or `cli`.
 *
 * The workspace is the name of the site the run manages. Errors are
 * `{ error: { code, message } }`: exchange 400 `INVALID_INPUT`, 401
 * `INVALID_OIDC_TOKEN`, 403 `GITHUB_CLAIMS_REFUSED`, 404 `UNKNOWN_WORKSPACE`,
 * 409 `OIDC_TOKEN_REPLAYED`, 429, 503 `OIDC_KEYS_UNAVAILABLE`; 401
 * `UNAUTHORIZED` when the exchange is switched off. Using a token: 401
 * `INVALID_ACCESS_TOKEN` (expired or revoked; exchange again), 403
 * `GITHUB_TOKEN_FORBIDDEN`, `SETTING_REFERENCE_NOT_ALLOWED`,
 * `REPOSITORY_CHANGE_NOT_ALLOWED`, `SITE_PROPERTY_NOT_ALLOWED`,
 * `WITHHELD_VALUE_REFUSED`, `DEPLOY_REF_NOT_ALLOWED` or
 * `DEPLOY_NOT_APPROVED`; 413 `BODY_TOO_LARGE`;
 * 429 `RATE_LIMITED`.
 */
export const GITHUB_TOKEN_EXCHANGE_PATH = "/platform/v1/auth/github";
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const GITHUB_OIDC_AUDIENCE = "deniz-cloud:terraform";
/** The one workflow file, on the caller's own ref, that may exchange. */
export const GITHUB_TERRAFORM_WORKFLOW = ".github/workflows/terraform.yml";
/**
 * The protected GitHub environment an `apply` job must declare: one per
 * workspace, so approving one app's run approves no other.
 */
export function githubApplyEnvironment(workspace: string): string {
  return `terraform-apply-${workspace}`;
}
/**
 * The one protected environment of a release. The job that declares it approves
 * the run's plans through `GITHUB_RELEASE_APPROVAL_PATH`; the run's other jobs
 * may then take `apply` tokens for the workspaces it named, and only those.
 * Not `production`: this repository already has an unprotected environment of
 * that name, and GitHub ignores case.
 */
export const GITHUB_RELEASE_ENVIRONMENT = "terraform-production";
export const GITHUB_RELEASE_APPROVAL_PATH = "/platform/v1/auth/github/approve";
export const GITHUB_RELEASE_APPROVAL_TTL_SECONDS = 24 * 60 * 60;
/** The only site environment a `dev` token may create, change or deploy. */
export const GITHUB_DEV_ENVIRONMENT = "dev";
/** What one site's dev environment may reserve, and be killed at. */
export const GITHUB_DEV_MAX_RESERVATION_MB = 512;
export const GITHUB_DEV_MAX_LIMIT_MB = 2_048;
/** The state a `dev` token works in, apart from the workspace's own. */
export function githubDevState(workspace: string): string {
  return `${workspace}--dev`;
}
/**
 * Stands in for a plain setting value that looks like a secret, in everything a
 * CI token reads. A write carrying it is refused.
 */
export const GITHUB_WITHHELD_VALUE = "__deniz_withheld__";
export const GITHUB_ACCESS_TOKEN_PREFIX = "dzg_";
export const GITHUB_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export const GITHUB_TOKEN_PROFILES = ["plan", "apply", "dev"] as const;
export const githubTokenProfileSchema = z.enum(GITHUB_TOKEN_PROFILES);
export type GithubTokenProfile = z.infer<typeof githubTokenProfileSchema>;

export const githubTokenRequestSchema = z
  .object({
    token: z.string().min(1).max(16_384),
    profile: githubTokenProfileSchema,
    workspace: groupNameSchema,
  })
  .strict();
export type GithubTokenRequest = z.infer<typeof githubTokenRequestSchema>;

export const githubTokenResponseSchema = z.object({
  accessToken: z.string().startsWith(GITHUB_ACCESS_TOKEN_PREFIX),
  tokenType: z.literal("Bearer"),
  expiresIn: z.number().int(),
  expiresAt: platformDateTimeSchema,
  profile: githubTokenProfileSchema,
  workspace: groupNameSchema,
  site: resourceIdSchema,
  /** Path on the API origin; lock and unlock are `/lock` and `/unlock` under it. */
  stateAddress: z.string(),
});
export type GithubTokenResponse = z.infer<typeof githubTokenResponseSchema>;

/** `digest` is what the approver saw, kept for the audit log. */
export const githubApprovedPlanSchema = z
  .object({
    workspace: groupNameSchema,
    commitSha: z.string().regex(/^[0-9a-f]{40}$/),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export type GithubApprovedPlan = z.infer<typeof githubApprovedPlanSchema>;

export const githubReleaseApprovalRequestSchema = z
  .object({
    token: z.string().min(1).max(16_384),
    plans: z.array(githubApprovedPlanSchema).min(1).max(100),
  })
  .strict();
export type GithubReleaseApprovalRequest = z.infer<
  typeof githubReleaseApprovalRequestSchema
>;

export const githubReleaseApprovalResponseSchema = z.object({
  runId: z.string(),
  workspaces: z.array(groupNameSchema),
  expiresAt: platformDateTimeSchema,
});
export type GithubReleaseApprovalResponse = z.infer<
  typeof githubReleaseApprovalResponseSchema
>;
