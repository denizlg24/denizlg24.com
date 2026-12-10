import { z } from "zod";

import { type FetchLike, type Probe, runProbe } from "../probes";

export const CONTROL_TIMEOUT_MS = 5_000;
export const CONTROL_BUDGET_MS = 1_000;
export const DEEP_TIMEOUT_MS = 30_000;
export const DEEP_BUDGET_MS = 10_000;

const deepBodySchema = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  checks: z.record(
    z.string(),
    z.object({
      status: z.enum(["ok", "degraded", "down"]),
      error: z.string().nullish(),
      message: z.string().nullish(),
    }),
  ),
});

export function describeDeepResult(
  httpStatus: number,
  body: unknown,
): { kind: "ok" } | { kind: "degraded" | "hard"; message: string } {
  const parsed = deepBodySchema.safeParse(body);
  if (!parsed.success) {
    return {
      kind: "hard",
      message:
        httpStatus >= 400
          ? `deep transaction answered ${httpStatus}`
          : "deep transaction body does not match its schema",
    };
  }
  const failing = Object.entries(parsed.data.checks)
    .filter(([, check]) => check.status !== "ok")
    .map(([name, check]) => {
      const detail = check.error ?? check.message;
      return detail ? `${name} (${detail})` : name;
    })
    .join(", ");
  if (parsed.data.status === "down") {
    return {
      kind: "hard",
      message: failing ? `down: ${failing}` : "deep transaction is down",
    };
  }
  if (parsed.data.status === "degraded") {
    return {
      kind: "degraded",
      message: failing ? `degraded: ${failing}` : "deep transaction degraded",
    };
  }
  return { kind: "ok" };
}

/**
 * Runs the API's own end-to-end transaction on the sentinel's schedule and
 * with the sentinel's timeout, so a slow API is judged here and not by the
 * thing that depends on the answer.
 */
export function deepTransactionProbe(
  url: string,
  readToken: () => Promise<string>,
  fetchImplementation: FetchLike = fetch,
): Probe {
  return () =>
    runProbe(DEEP_TIMEOUT_MS, async (signal) => {
      const response = await fetchImplementation(url, {
        headers: { authorization: `Bearer ${await readToken()}` },
        signal,
      });
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
      return describeDeepResult(response.status, body);
    });
}
