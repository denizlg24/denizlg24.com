import {
  AuthorizationResponseError,
  type AuthState,
  AuthUnavailableError,
  createPublicClient,
  type PublicClient,
} from "@denizlg24/auth/client";
import {
  type DesktopAuthConfig,
  desktopAuthConfigSchema,
} from "@repo/schemas/cloud";
import { sobraPracticeAuth } from "@repo/schemas/sobra";
import * as WebBrowser from "expo-web-browser";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { API_URL, REDIRECT_URI } from "./config";
import { secureStorage } from "./secure-storage";

export type SessionStatus = "loading" | "signed-out" | "signed-in";

export interface SessionState {
  status: SessionStatus;
  signingIn: boolean;
  error: string | null;
}

/** What the server offers: people to pick on a practice server, else deniz auth. */
export type SignInOffer =
  | { kind: "practice"; people: string[] }
  | { kind: "deniz"; config: DesktopAuthConfig };

const CONFIG_KEY = "sobra.auth-config";
const PRACTICE_KEY = "sobra.practice-token";
const STORAGE_KEY = "sobra-auth";

const offerSchema = z.union([
  sobraPracticeAuth.transform(
    ({ people }): SignInOffer => ({ kind: "practice", people }),
  ),
  desktopAuthConfigSchema.transform(
    (config): SignInOffer => ({ kind: "deniz", config }),
  ),
]);

let state: SessionState = { status: "loading", signingIn: false, error: null };
let client: PublicClient | null = null;
let config: DesktopAuthConfig | null = null;
let practice: string | null = null;
let detach: (() => void) | null = null;
let hydrating: Promise<void> | null = null;
const listeners = new Set<() => void>();

function setState(patch: Partial<SessionState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function follow(next: AuthState) {
  if (next.status === "loading") return;
  setState({
    status: next.status,
    error:
      next.status === "signed-out" && next.error === "session_expired"
        ? "You were signed out. Sign in again."
        : next.status === "signed-in"
          ? null
          : state.error,
  });
}

function attach(next: DesktopAuthConfig): PublicClient {
  detach?.();
  config = next;
  client = createPublicClient({
    issuer: next.issuer,
    clientId: next.clientId,
    resource: next.resource,
    redirectUri: REDIRECT_URI,
    storage: secureStorage,
    storageKey: STORAGE_KEY,
  });
  detach = client.subscribe(follow);
  return client;
}

function sameConfig(a: DesktopAuthConfig | null, b: DesktopAuthConfig) {
  return (
    a !== null &&
    a.issuer === b.issuer &&
    a.clientId === b.clientId &&
    a.resource === b.resource
  );
}

function friendly(error: unknown): string {
  if (error instanceof AuthUnavailableError) {
    return "Can’t reach the sign-in service. Check your connection.";
  }
  if (error instanceof AuthorizationResponseError) {
    return error.reason === "access_denied"
      ? "Sign-in was cancelled."
      : "Sign-in didn’t work. Try again.";
  }
  return "Sign-in didn’t work. Try again.";
}

export const session = {
  getState: (): SessionState => state,

  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  hydrate(): Promise<void> {
    hydrating ??= (async () => {
      practice = (await secureStorage.get(PRACTICE_KEY)) ?? null;
      if (practice) {
        setState({ status: "signed-in" });
        return;
      }
      const raw = await secureStorage.get(CONFIG_KEY);
      const parsed = raw
        ? desktopAuthConfigSchema.safeParse(JSON.parse(raw))
        : null;
      if (!parsed?.success) {
        setState({ status: "signed-out" });
        return;
      }
      follow(await attach(parsed.data).ready());
    })().catch(() => {
      setState({ status: "signed-out" });
    });
    return hydrating;
  },

  async offer(): Promise<SignInOffer> {
    const response = await fetch(`${API_URL}/api/public/native-auth`);
    if (!response.ok) throw new Error(`native_auth_${response.status}`);
    return offerSchema.parse(await response.json());
  },

  async signIn(fresh: DesktopAuthConfig): Promise<void> {
    if (state.signingIn) return;
    setState({ signingIn: true, error: null });
    try {
      let current = client;
      if (!current || !sameConfig(config, fresh)) {
        current = attach(fresh);
        await secureStorage.set(CONFIG_KEY, JSON.stringify(fresh));
      }
      const url = await current.createSignIn();
      // Not ephemeral: someone already signed in to deniz auth in the browser
      // comes straight back.
      const result = await WebBrowser.openAuthSessionAsync(url, REDIRECT_URI, {
        preferEphemeralSession: false,
      });
      if (result.type !== "success") return;
      await current.handleCallback(result.url);
    } catch (error) {
      setState({ error: friendly(error) });
    } finally {
      setState({ signingIn: false });
    }
  },

  async signInAs(name: string): Promise<void> {
    if (state.signingIn) return;
    setState({ signingIn: true, error: null });
    try {
      const response = await fetch(`${API_URL}/api/public/practice`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) throw new Error(`practice_${response.status}`);
      const { token } = z
        .object({ token: z.string() })
        .parse(await response.json());
      await secureStorage.set(PRACTICE_KEY, token);
      practice = token;
      setState({ status: "signed-in" });
    } catch (error) {
      setState({ error: friendly(error) });
    } finally {
      setState({ signingIn: false });
    }
  },

  async signOut(message: string | null = null): Promise<void> {
    if (practice) {
      practice = null;
      await secureStorage.remove(PRACTICE_KEY);
    }
    if (client) await client.signOut();
    setState({ status: "signed-out", error: message });
  },

  /** Null when signed out; throws `AuthUnavailableError` when the issuer cannot be reached. */
  async getAccessToken(): Promise<string | null> {
    await session.hydrate();
    if (practice) return practice;
    return client ? client.getAccessToken() : null;
  },
};

export function useSession(): SessionState {
  return useSyncExternalStore(
    session.subscribe,
    session.getState,
    session.getState,
  );
}
