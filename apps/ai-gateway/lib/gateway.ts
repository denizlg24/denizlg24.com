import "server-only";
import { type GatewayState, gatewayStateSchema } from "@repo/llm-core/contract";
import { cache } from "react";

/** Null when the console has no gateway configured. */
export async function gatewayFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response | null> {
  const base = process.env.LLMS_GATEWAY_URL;
  const token = process.env.LLMS_INTERNAL_TOKEN;
  if (!base || !token) return null;
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  return fetch(new URL(path, base), {
    ...init,
    headers,
    cache: "no-store",
    redirect: "error",
  });
}

/** The cache on the other side is 5 s, so a failed reload only costs that. */
export async function reloadConfig(): Promise<void> {
  try {
    await gatewayFetch("/internal/config/reload", {
      method: "POST",
      signal: AbortSignal.timeout(2_000),
    });
  } catch {}
}

export async function wakeRun(runId: string): Promise<void> {
  try {
    await gatewayFetch(`/internal/eval-runs/${runId}/wake`, {
      method: "POST",
      signal: AbortSignal.timeout(2_000),
    });
  } catch {}
}

/** Null when the gateway did not answer. */
export const loadGatewayState = cache(
  async (): Promise<GatewayState | null> => {
    try {
      const response = await gatewayFetch("/internal/state", {
        signal: AbortSignal.timeout(3_000),
      });
      if (!response?.ok) return null;
      const parsed = gatewayStateSchema.safeParse(await response.json());
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  },
);
