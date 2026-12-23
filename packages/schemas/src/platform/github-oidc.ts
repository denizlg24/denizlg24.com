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
 * `REPOSITORY_CHANGE_NOT_ALLOWED` or `DEPLOY_REF_NOT_ALLOWED`.
 */
export const GITHUB_TOKEN_EXCHANGE_PATH = "/platform/v1/auth/github";
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const GITHUB_OIDC_AUDIENCE = "deniz-cloud:terraform";
/** The one workflow file, on the caller's own ref, that may exchange. */
export const GITHUB_TERRAFORM_WORKFLOW = ".github/workflows/terraform.yml";
/** The protected GitHub environment an `apply` job must declare. */
export const GITHUB_APPLY_ENVIRONMENT = "terraform-apply";
export const GITHUB_ACCESS_TOKEN_PREFIX = "dzg_";
export const GITHUB_ACCESS_TOKEN_TTL_SECONDS = 15 * 60;

export const GITHUB_TOKEN_PROFILES = ["plan", "apply"] as const;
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
