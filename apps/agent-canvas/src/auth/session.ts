import {
  type DesktopAuthConfig,
  desktopAuthConfigSchema,
} from "@repo/schemas/cloud";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import {
  loadKeyValueStore,
  openExternal,
  platformFetch,
  SITE_ORIGIN,
} from "../platform";
import { listenForRedirect } from "./loopback";
import { codeChallenge, randomToken } from "./pkce";

/**
 * The same session apps/desktop keeps against denizlg24.com, as the same
 * `native` public client: authorization code + PKCE in the system browser,
 * loopback redirect, refresh token persisted on this device, access token
 * refreshed on demand.
 */

const STORE_FILENAME = "auth.json";
const SESSION_KEY = "session";
const REFRESH_MARGIN_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const SCOPE = "openid offline_access";
const CANCELLED = "cancelled";

const persistedSessionSchema = desktopAuthConfigSchema.extend({
  refreshToken: z.string().min(1),
  accessToken: z.string().min(1),
  accessTokenExpiresAt: z.number(),
});
type PersistedSession = z.infer<typeof persistedSessionSchema>;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number(),
  refresh_token: z.string().min(1).optional(),
});

const oauthErrorSchema = z.object({
  error: z.string(),
  error_description: z.string().optional(),
});

export type AuthState = {
  status: "loading" | "signed-in" | "signed-out";
  signIn: "idle" | "waiting" | "exchanging";
  error: string | null;
};

export class NotSignedInError extends Error {
  constructor() {
    super("Not signed in");
    this.name = "NotSignedInError";
  }
}

class OAuthGrantError extends Error {
  constructor(
    readonly code: string,
    description?: string,
  ) {
    super(description ? `${code}: ${description}` : code);
    this.name = "OAuthGrantError";
  }

  /** The grant itself is gone: revoked, expired, or its client disabled. */
  get terminal(): boolean {
    return this.code === "invalid_grant" || this.code === "invalid_client";
  }
}

let state: AuthState = { status: "loading", signIn: "idle", error: null };
const listeners = new Set<() => void>();
function setState(patch: Partial<AuthState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useAuth = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );

let session: PersistedSession | null = null;
let hydrating: Promise<void> | null = null;
let refreshing: Promise<string> | null = null;
let signInAbort: AbortController | null = null;

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function persist(next: PersistedSession | null): Promise<void> {
  session = next;
  const store = await loadKeyValueStore(STORE_FILENAME);
  if (next) await store.set(SESSION_KEY, next);
  else await store.delete(SESSION_KEY);
}

async function discoverConfig(): Promise<DesktopAuthConfig> {
  const res = await platformFetch(`${SITE_ORIGIN}/api/public/desktop-auth`);
  if (res.status === 404)
    throw new Error("Sign-in is not configured on the server");
  if (!res.ok)
    throw new Error(`Sign-in discovery failed with HTTP ${res.status}`);
  return desktopAuthConfigSchema.parse(await res.json());
}

function authorizationUrl(
  config: DesktopAuthConfig,
  input: { redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(`${config.issuer}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    scope: SCOPE,
    resource: config.resource,
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

async function tokenRequest(
  issuer: string,
  params: Record<string, string>,
): Promise<z.infer<typeof tokenResponseSchema>> {
  const res = await platformFetch(`${issuer}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const parsed = oauthErrorSchema.safeParse(body);
    throw parsed.success
      ? new OAuthGrantError(parsed.data.error, parsed.data.error_description)
      : new OAuthGrantError(`http_${res.status}`);
  }
  return tokenResponseSchema.parse(body);
}

async function refresh(current: PersistedSession): Promise<string> {
  try {
    const tokens = await tokenRequest(current.issuer, {
      grant_type: "refresh_token",
      refresh_token: current.refreshToken,
      client_id: current.clientId,
      resource: current.resource,
    });
    await persist({
      ...current,
      // Refresh tokens rotate; keeping the old one past its reuse grace would
      // turn the next refresh into a sign-out.
      refreshToken: tokens.refresh_token ?? current.refreshToken,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
    });
    return tokens.access_token;
  } catch (error) {
    if (error instanceof OAuthGrantError && error.terminal) {
      await persist(null).catch(() => undefined);
      setState({ status: "signed-out" });
      throw new NotSignedInError();
    }
    throw error;
  }
}

/** Loads the persisted session once; every token read waits on it. */
export function hydrateAuth(): Promise<void> {
  hydrating ??= (async () => {
    try {
      const store = await loadKeyValueStore(STORE_FILENAME);
      const parsed = persistedSessionSchema.safeParse(
        await store.get(SESSION_KEY),
      );
      session = parsed.success ? parsed.data : null;
    } catch {
      session = null;
    }
    setState({ status: session ? "signed-in" : "signed-out" });
  })();
  return hydrating;
}

/**
 * A token good for at least `REFRESH_MARGIN_MS`. Pass the token a request was
 * just refused with as `rejected`: if the session has already moved past it,
 * the newer token comes back without another round trip, so two concurrent
 * 401s never spend two refresh tokens.
 */
export async function getAccessToken(
  options: { rejected?: string } = {},
): Promise<string> {
  await hydrateAuth();
  const current = session;
  if (!current) throw new NotSignedInError();
  const stale =
    current.accessToken === options.rejected ||
    current.accessTokenExpiresAt - Date.now() <= REFRESH_MARGIN_MS;
  if (!stale) return current.accessToken;
  refreshing ??= refresh(current).finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function signIn(): Promise<void> {
  if (state.signIn !== "idle") return;
  const abort = new AbortController();
  signInAbort = abort;
  const timeout = setTimeout(
    () => abort.abort(new Error("Sign-in timed out")),
    SIGN_IN_TIMEOUT_MS,
  );
  setState({ signIn: "waiting", error: null });
  try {
    const config = await discoverConfig();
    const verifier = randomToken();
    const expected = randomToken();
    const challenge = await codeChallenge(verifier);
    const listener = await listenForRedirect(abort.signal);
    await openExternal(
      authorizationUrl(config, {
        redirectUri: listener.redirectUri,
        state: expected,
        challenge,
      }),
    );
    const callback = await listener.callback;
    setState({ signIn: "exchanging" });
    const params = callback.searchParams;
    const error = params.get("error");
    if (error)
      throw new OAuthGrantError(error, params.get("error_description") ?? "");
    if (params.get("state") !== expected)
      throw new Error("Authorization response did not match this sign-in");
    const code = params.get("code");
    if (!code) throw new Error("Authorization response carried no code");
    const tokens = await tokenRequest(config.issuer, {
      grant_type: "authorization_code",
      code,
      redirect_uri: listener.redirectUri,
      client_id: config.clientId,
      code_verifier: verifier,
      resource: config.resource,
    });
    if (!tokens.refresh_token)
      throw new Error("Authorization server issued no refresh token");
    await persist({
      ...config,
      refreshToken: tokens.refresh_token,
      accessToken: tokens.access_token,
      accessTokenExpiresAt: Date.now() + tokens.expires_in * 1000,
    });
    setState({ status: "signed-in", error: null });
  } catch (error) {
    if (abort.signal.reason !== CANCELLED) {
      const cause = abort.signal.aborted ? abort.signal.reason : error;
      setState({ error: messageOf(cause) });
    }
  } finally {
    clearTimeout(timeout);
    signInAbort = null;
    // Releases the callback listener whichever way the flow ended.
    if (!abort.signal.aborted) abort.abort(CANCELLED);
    setState({ signIn: "idle" });
  }
}

export function cancelSignIn(): void {
  signInAbort?.abort(CANCELLED);
}

export function clearAuthError(): void {
  setState({ error: null });
}

/** Clears this device first; revocation is best-effort so an offline sign-out still signs out. */
export async function signOut(): Promise<void> {
  const current = session;
  await persist(null).catch(() => {
    session = null;
  });
  setState({ status: "signed-out", error: null });
  if (!current) return;
  try {
    await platformFetch(`${current.issuer}/oauth2/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: current.refreshToken,
        token_type_hint: "refresh_token",
        client_id: current.clientId,
      }).toString(),
    });
  } catch {
    // The device is already signed out; the grant expires on its own.
  }
}
