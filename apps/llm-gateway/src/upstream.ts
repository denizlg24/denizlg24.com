import type { ModelRow } from "./config";
import { GatewayError } from "./errors";
import { asObject, asString, parseJson } from "./json";
import { logError } from "./log";

export type UpstreamKeys = Record<string, string | undefined>;

export function upstreamUrl(model: ModelRow, path: string): string {
  return `${model.upstreamUrl.replace(/\/+$/, "").replace(/\/v1$/, "")}${path}`;
}

export function upstreamHeaders(model: ModelRow, keys: UpstreamKeys): Headers {
  const headers = new Headers({ "accept-encoding": "identity" });
  if (model.upstreamKeyEnv) {
    const key = keys[model.upstreamKeyEnv];
    if (key) headers.set("authorization", `Bearer ${key}`);
    else
      logError("engine key", new Error(`${model.upstreamKeyEnv} is not set`));
  }
  return headers;
}

export function unreachable(): GatewayError {
  return new GatewayError(
    502,
    "upstream_unavailable",
    "The model engine is unavailable",
  );
}

export async function postUpstream(
  model: ModelRow,
  keys: UpstreamKeys,
  path: string,
  body: string,
  accept: string | null,
  signal: AbortSignal,
): Promise<Response> {
  const headers = upstreamHeaders(model, keys);
  headers.set("content-type", "application/json");
  if (accept) headers.set("accept", accept);
  try {
    return await fetch(upstreamUrl(model, path), {
      method: "POST",
      headers,
      body,
      signal,
      redirect: "manual",
      // A cold prompt is silent for longer than Bun's five-minute default.
      timeout: false,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    logError("engine request", error);
    throw unreachable();
  }
}

/** The engine's refusal, to be retold in the caller's dialect. */
export function upstreamError(status: number, text: string): GatewayError {
  const parsed = asObject(parseJson(text));
  const error = asObject(parsed?.error);
  const message =
    asString(error?.message) ??
    asString(parsed?.error) ??
    asString(parsed?.message) ??
    (text.slice(0, 500) || `The model engine answered ${status}`);
  if (status < 400) return unreachable();
  return new GatewayError(status, "upstream_error", message, {
    type: asString(error?.type),
  });
}
