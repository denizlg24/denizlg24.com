import { OAUTH_SUPERUSER_SCOPE } from "@repo/schemas/cloud";
import { z } from "zod";
import { requireClientId, type Settings } from "../config";
import { CliError, messageOf } from "../errors";
import { listenForRedirect } from "./loopback";
import { codeChallenge, randomToken } from "./pkce";
import {
  clearSession,
  loadSession,
  type StoredSession,
  saveSession,
} from "./store";

const REFRESH_MARGIN_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const USER_SCOPE = "openid offline_access";

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number(),
  refresh_token: z.string().min(1).optional(),
});
type TokenResponse = z.infer<typeof tokenResponseSchema>;

const oauthErrorSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

class OAuthGrantError extends Error {
  constructor(
    readonly code: string,
    description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
  }

  get terminal(): boolean {
    return this.code === "invalid_grant" || this.code === "invalid_client";
  }
}

export class NotSignedInError extends CliError {
  constructor() {
    super("NOT_SIGNED_IN", "Not signed in: run `dz login`");
  }
}

async function tokenRequest(
  issuer: string,
  params: Record<string, string>,
  basicCredentials?: { id: string; secret: string },
): Promise<TokenResponse> {
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (basicCredentials) {
    const pair = `${encodeURIComponent(basicCredentials.id)}:${encodeURIComponent(basicCredentials.secret)}`;
    headers.authorization = `Basic ${btoa(pair)}`;
  }
  const response = await fetch(`${issuer}/oauth2/token`, {
    method: "POST",
    headers,
    body: new URLSearchParams(params).toString(),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = oauthErrorSchema.safeParse(body);
    throw parsed.success
      ? new OAuthGrantError(parsed.data.error, parsed.data.error_description)
      : new OAuthGrantError(`http_${response.status}`);
  }
  return tokenResponseSchema.parse(body);
}

function authorizationUrl(
  settings: Settings,
  clientId: string,
  input: { redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(`${settings.issuer}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: input.redirectUri,
    scope: USER_SCOPE,
    resource: settings.apiUrl,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

function openBrowser(url: string): void {
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    Bun.spawn([opener, url], { stdout: "ignore", stderr: "ignore" });
  } catch {
    // The URL is printed regardless.
  }
}

export async function login(
  settings: Settings,
  options: { browser: boolean },
): Promise<void> {
  const clientId = requireClientId(settings);
  const verifier = randomToken();
  const state = randomToken();
  const challenge = await codeChallenge(verifier);
  const listener = listenForRedirect(SIGN_IN_TIMEOUT_MS);
  try {
    const url = authorizationUrl(settings, clientId, {
      redirectUri: listener.redirectUri,
      state,
      challenge,
    });
    console.error(`Open to sign in:\n${url}`);
    if (options.browser) openBrowser(url);
    const callback = await listener.callback;

    const error = callback.searchParams.get("error");
    if (error) {
      throw new CliError(
        "AUTHORIZATION_REFUSED",
        callback.searchParams.get("error_description") ?? error,
      );
    }
    if (callback.searchParams.get("state") !== state) {
      throw new CliError(
        "STATE_MISMATCH",
        "Authorization response did not match this sign-in",
      );
    }
    const code = callback.searchParams.get("code");
    if (!code) {
      throw new CliError("NO_CODE", "Authorization response carried no code");
    }
    const tokens = await tokenRequest(settings.issuer, {
      grant_type: "authorization_code",
      code,
      redirect_uri: listener.redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: settings.apiUrl,
    });
    if (!tokens.refresh_token) {
      throw new CliError(
        "NO_REFRESH_TOKEN",
        "Authorization server issued no refresh token",
      );
    }
    await saveSession({
      issuer: settings.issuer,
      clientId,
      resource: settings.apiUrl,
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
    });
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError("LOGIN_FAILED", messageOf(error));
  } finally {
    listener.close();
  }
}

/** Best-effort revoke: signing out must work offline, so the local copy goes first. */
export async function logout(settings: Settings): Promise<boolean> {
  const current = await loadSession(settings.issuer);
  await clearSession(settings.issuer);
  if (!current) return false;
  try {
    await fetch(`${settings.issuer}/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: current.refreshToken,
        token_type_hint: "refresh_token",
        client_id: current.clientId,
      }).toString(),
    });
  } catch (error) {
    console.error(`warning: revocation failed: ${messageOf(error)}`);
  }
  return true;
}

let refreshing: Promise<string> | null = null;
let servicePrincipalToken: { token: string; expiresAt: number } | null = null;

async function refresh(
  settings: Settings,
  current: StoredSession,
): Promise<string> {
  try {
    const tokens = await tokenRequest(current.issuer, {
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
      client_id: current.clientId,
      resource: current.resource,
    });
    await saveSession({
      ...current,
      // The server rotates refresh tokens; the old one is dead after its grace.
      refreshToken: tokens.refresh_token ?? current.refreshToken,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
    });
    return tokens.access_token;
  } catch (error) {
    if (error instanceof OAuthGrantError && error.terminal) {
      // Another dz process may have won the rotation race and stored the new pair.
      const latest = await loadSession(settings.issuer);
      if (latest && latest.refreshToken !== current.refreshToken) {
        return latest.accessToken;
      }
      await clearSession(settings.issuer);
      throw new NotSignedInError();
    }
    throw new CliError("TOKEN_REFRESH_FAILED", messageOf(error));
  }
}

async function clientCredentialsToken(settings: Settings): Promise<string> {
  if (
    servicePrincipalToken &&
    servicePrincipalToken.expiresAt - Date.now() > REFRESH_MARGIN_MS
  ) {
    return servicePrincipalToken.token;
  }
  if (!settings.clientId || !settings.clientSecret)
    throw new NotSignedInError();
  try {
    // Service clients are registered for client_secret_basic only.
    const tokens = await tokenRequest(
      settings.issuer,
      {
        grant_type: "client_credentials",
        scope: OAUTH_SUPERUSER_SCOPE,
        resource: settings.apiUrl,
      },
      { id: settings.clientId, secret: settings.clientSecret },
    );
    servicePrincipalToken = {
      token: tokens.access_token,
      expiresAt: Date.now() + tokens.expires_in * 1000,
    };
    return tokens.access_token;
  } catch (error) {
    throw new CliError("TOKEN_REQUEST_FAILED", messageOf(error));
  }
}

/**
 * A token good for at least the refresh margin. Pass the token a request was
 * just refused with as `rejected`: a session that has already moved past it
 * returns the newer token without spending another refresh token.
 */
export async function getAccessToken(
  settings: Settings,
  options: { rejected?: string } = {},
): Promise<string> {
  if (settings.clientSecret) {
    if (options.rejected) servicePrincipalToken = null;
    return clientCredentialsToken(settings);
  }
  const current = await loadSession(settings.issuer);
  if (!current) throw new NotSignedInError();
  const stale =
    current.accessToken === options.rejected ||
    current.accessTokenExpiresAt - Date.now() <= REFRESH_MARGIN_MS;
  if (!stale) return current.accessToken;
  refreshing ??= refresh(settings, current).finally(() => {
    refreshing = null;
  });
  return refreshing;
}
