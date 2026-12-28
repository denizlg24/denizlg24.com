import { AuthUnavailableError } from "@denizlg24/auth/client";
import type { z } from "zod";
import { session } from "./auth";
import { API_URL } from "./config";
import { ApiError, NetworkError } from "./errors";
import { createStore } from "./store";

export type QueryParams = Record<
  string,
  string | number | boolean | null | undefined
>;

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Serialised as JSON. */
  body?: object;
  query?: QueryParams;
  signal?: AbortSignal;
}

/** False from a request that never got through until one does. */
export const reachable = createStore(true);

const TIMEOUT_MS = 60_000;

function apiUrl(path: string, query?: QueryParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    params.append(key, String(value));
  }
  const search = params.toString();
  return `${API_URL}/api/v1/${path}${search ? `?${search}` : ""}`;
}

async function errorCode(response: Response): Promise<string | null> {
  const body: unknown = await response.json().catch(() => null);
  return body &&
    typeof body === "object" &&
    "error" in body &&
    typeof body.error === "string"
    ? body.error
    : null;
}

function offline(cause: unknown): NetworkError {
  reachable.set(false);
  return new NetworkError(cause);
}

async function send(path: string, options: RequestOptions): Promise<Response> {
  let token: string | null;
  try {
    token = await session.getAccessToken();
  } catch (error) {
    if (error instanceof AuthUnavailableError) throw offline(error);
    throw error;
  }
  if (!token) {
    await session.signOut();
    throw new ApiError(401, "signed_out");
  }
  const { signal } = options;
  const timeout = new AbortController();
  const stop = () => timeout.abort();
  const timer = setTimeout(stop, TIMEOUT_MS);
  signal?.addEventListener("abort", stop);
  let response: Response;
  try {
    response = await fetch(apiUrl(path, options.query), {
      method: options.method ?? (options.body ? "POST" : "GET"),
      signal: timeout.signal,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(options.body ? { "content-type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw offline(error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
  if (!reachable.get()) reachable.set(true);
  if (response.status === 401) {
    // The SDK refreshes before expiry, so a refused token means the grant is gone.
    await session.signOut("You were signed out. Sign in again.");
  }
  if (!response.ok) {
    throw new ApiError(response.status, await errorCode(response));
  }
  return response;
}

/** JSON in, JSON out under `/api/v1/`, parsed with the contract's schema. */
export async function api<S extends z.ZodType>(
  path: string,
  schema: S,
  options: RequestOptions = {},
): Promise<z.infer<S>> {
  return schema.parse(await (await send(path, options)).json());
}

/** For routes whose answer the app does not read. */
export async function apiVoid(
  path: string,
  options: RequestOptions = {},
): Promise<void> {
  await send(path, options);
}
