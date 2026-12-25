import {
  GITHUB_OIDC_AUDIENCE,
  GITHUB_TOKEN_EXCHANGE_PATH,
  githubTokenRequestSchema,
  githubTokenResponseSchema,
  PLATFORM_CALLER_HEADER,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Settings } from "../config";
import { CliError, messageOf, UsageError } from "../errors";
import {
  cachedSource,
  type IssuedToken,
  type TokenSource,
} from "./token-source";

const REQUEST_TIMEOUT_MS = 30_000;

const idTokenSchema = z.object({ value: z.string().regex(/^\S+$/) });

/**
 * Has the runner redact `secret` from the log from here on. stderr, because the
 * runner reads workflow commands there too and stdout carries the command's output.
 */
function mask(secret: string): void {
  process.stderr.write(`::add-mask::${secret}\n`);
}

async function call(
  code: string,
  url: string | URL,
  init: RequestInit,
): Promise<{ response: Response; body: unknown }> {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      verbose: false,
    });
    return { response, body: await response.json().catch(() => null) };
  } catch (error) {
    throw new CliError(code, messageOf(error));
  }
}

/** One per exchange: the API accepts each ID token once. */
async function requestIdToken(): Promise<string> {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    throw new CliError(
      "GITHUB_ID_TOKEN_UNAVAILABLE",
      "No GitHub ID token to request: give the job `permissions: id-token: write`",
    );
  }
  const url = new URL(requestUrl);
  url.searchParams.set("audience", GITHUB_OIDC_AUDIENCE);
  const { response, body } = await call("GITHUB_ID_TOKEN_FAILED", url, {
    headers: { authorization: `bearer ${requestToken}` },
  });
  const parsed = idTokenSchema.safeParse(body);
  if (!response.ok || !parsed.success) {
    throw new CliError(
      "GITHUB_ID_TOKEN_FAILED",
      `GitHub answered ${response.status} without an ID token`,
    );
  }
  mask(parsed.data.value);
  return parsed.data.value;
}

async function exchange(
  apiUrl: string,
  target: { profile: string; workspace: string },
): Promise<IssuedToken> {
  const token = await requestIdToken();
  const { response, body } = await call(
    "GITHUB_EXCHANGE_FAILED",
    `${apiUrl}${GITHUB_TOKEN_EXCHANGE_PATH}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [PLATFORM_CALLER_HEADER]: "cli",
      },
      body: JSON.stringify({ token, ...target }),
    },
  );
  if (!response.ok) {
    const refused = platformErrorResponseSchema.safeParse(body);
    throw refused.success
      ? new CliError(
          refused.data.error.code,
          refused.data.error.message.replaceAll(token, "[id token]"),
        )
      : new CliError(
          "GITHUB_EXCHANGE_FAILED",
          `The token exchange answered ${response.status}`,
        );
  }
  const issued = githubTokenResponseSchema.safeParse(body);
  if (!issued.success) {
    throw new CliError(
      "GITHUB_EXCHANGE_FAILED",
      "The token exchange returned an unexpected body",
    );
  }
  mask(issued.data.accessToken);
  return {
    token: issued.data.accessToken,
    expiresAt: Date.now() + issued.data.expiresIn * 1000,
  };
}

export function usesGithub(settings: Settings): boolean {
  return Boolean(settings.githubProfile || settings.githubWorkspace);
}

export function githubSource(settings: Settings): TokenSource {
  const { profile, workspace } = githubTokenRequestSchema.shape;
  const target = z.object({ profile, workspace }).safeParse({
    profile: settings.githubProfile,
    workspace: settings.githubWorkspace,
  });
  if (!target.success) {
    throw new UsageError(
      "GitHub Actions sign-in needs DZ_GITHUB_PROFILE=plan|apply|dev and DZ_GITHUB_WORKSPACE=<site>",
    );
  }
  return cachedSource(() => exchange(settings.apiUrl, target.data));
}
