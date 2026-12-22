import {
  type ForgeHealth,
  forgeHealthSchema,
  type HealthCheck,
} from "@repo/schemas/cloud";

/** A sample older than this means the sentinel stopped sampling, whatever it last said. */
export const FORGE_HEALTH_STALE_MS = 60_000;

/** What the forge-health sentinel said about the host, collapsed into a check. */
export function interpretForgeSentinel(
  status: number,
  body: unknown,
  latencyMs: number,
  nowMs: number,
): HealthCheck {
  const parsed = forgeHealthSchema.safeParse(body);
  if (!parsed.success) {
    return status >= 500
      ? { status: "down", latencyMs, message: `HTTP ${status}` }
      : {
          status: "degraded",
          latencyMs,
          message: "The forge-health response was unreadable",
        };
  }
  const health: ForgeHealth = parsed.data;
  const named = (wanted: (checkStatus: string) => boolean): string =>
    Object.entries(health.checks)
      .filter(([, check]) => wanted(check.status))
      .map(([name, check]) =>
        check.message ? `${name} (${check.message})` : name,
      )
      .join(", ");

  if (health.status === "down") {
    return {
      status: "down",
      latencyMs,
      message: named((value) => value === "down") || "The host is down",
    };
  }
  if (health.sampledAt !== null) {
    const ageMs = nowMs - Date.parse(health.sampledAt);
    if (ageMs > FORGE_HEALTH_STALE_MS) {
      return {
        status: "degraded",
        latencyMs,
        message: `stale: last sample ${Math.round(ageMs / 1_000)}s ago`,
      };
    }
  }
  if (health.status === "starting") {
    return {
      status: "degraded",
      latencyMs,
      message: "forge-health is starting",
    };
  }
  if (health.status === "degraded") {
    const degraded = named((value) => value !== "ok");
    return {
      status: "degraded",
      latencyMs,
      message: degraded ? `degraded: ${degraded}` : "The host is degraded",
    };
  }
  return { status: "ok", latencyMs, message: null };
}
