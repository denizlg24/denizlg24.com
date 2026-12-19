import type { Database } from "@repo/cloud-core";
import { metricsSamples } from "@repo/cloud-core/db/schema";
import {
  deploymentKindSchema,
  type ForgeEdgeRoute,
  type ForgeNetworkOverview,
  type ForgeNetworkSnapshot,
  forgeNetworkSnapshotSchema,
} from "@repo/schemas/cloud";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import type { DeployAgentProxy } from "../deploy/proxy";

export const TRAFFIC_WINDOW_MINUTES = 60;

const agentRouteSchema = z.object({
  deploymentId: z.string(),
  projectSlug: z.string(),
  kind: deploymentKindSchema.optional(),
  hostnames: z.array(z.string()),
  upstream: z.string(),
  redirectHostnames: z.array(z.string()).optional(),
  canonical: z.string().nullable().optional(),
});

const TRAFFIC_METRICS = [
  "requests.count",
  "requests.5xx",
  "request.duration_ms.p95",
] as const;

interface Traffic {
  requests: number;
  errors5xx: number;
  p95Ms: number | null;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface ForgeNetworkServiceOptions {
  db: Database;
  deployAgent: DeployAgentProxy | null;
  now?: () => Date;
}

/**
 * The Network page's data: the agent's collector snapshot, its live Caddy
 * routing table, and each route's last hour of traffic out of the samples the
 * monitor already stores. Read on request; the collector's own one-minute
 * cadence is the refresh rate, so nothing here polls.
 */
export class ForgeNetworkService {
  readonly #options: ForgeNetworkServiceOptions;

  constructor(options: ForgeNetworkServiceOptions) {
    this.#options = options;
  }

  async overview(): Promise<ForgeNetworkOverview> {
    const [snapshot, routes] = await Promise.all([
      this.#snapshot().then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({ value: null, error: describe(error) }),
      ),
      this.#routes().then(
        (value) => ({ value, error: null }),
        (error: unknown) => ({
          value: [] as ForgeEdgeRoute[],
          error: describe(error),
        }),
      ),
    ]);
    return {
      snapshot: snapshot.value,
      error: snapshot.error,
      routes: routes.value,
      routesError: routes.error,
      trafficWindowMinutes: TRAFFIC_WINDOW_MINUTES,
    };
  }

  #agent(): DeployAgentProxy {
    if (!this.#options.deployAgent) {
      throw new Error("The Forge deploy agent is not configured");
    }
    return this.#options.deployAgent;
  }

  async #get(path: string): Promise<unknown> {
    const response = await this.#agent().json<unknown>(path, {
      method: "GET",
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Forge deploy agent returned ${response.status}`);
    }
    return response.body;
  }

  async #snapshot(): Promise<ForgeNetworkSnapshot> {
    return z
      .object({ snapshot: forgeNetworkSnapshotSchema })
      .parse(await this.#get("/network")).snapshot;
  }

  async #routes(): Promise<ForgeEdgeRoute[]> {
    const { routes } = z
      .object({ routes: z.array(agentRouteSchema) })
      .parse(await this.#get("/routes"));
    const traffic = await this.#traffic(
      routes.map((route) => route.deploymentId),
    );
    return routes
      .map((route) => {
        const seen = traffic.get(route.deploymentId);
        return {
          deploymentId: route.deploymentId,
          project: route.projectSlug,
          kind: route.kind ?? null,
          hostnames: route.hostnames,
          redirectHostnames: route.redirectHostnames ?? [],
          canonical: route.canonical ?? null,
          upstream: route.upstream,
          requests: seen?.requests ?? null,
          errors5xx: seen?.errors5xx ?? null,
          p95Ms: seen?.p95Ms ?? null,
        };
      })
      .sort(
        (a, b) =>
          (b.requests ?? -1) - (a.requests ?? -1) ||
          a.project.localeCompare(b.project),
      );
  }

  /** Raw 30 s samples only: the 300 s rollup averages counts and would undercount. */
  async #traffic(deploymentIds: string[]): Promise<Map<string, Traffic>> {
    const traffic = new Map<string, Traffic>();
    if (deploymentIds.length === 0) return traffic;
    const now = this.#options.now?.() ?? new Date();
    const since = new Date(now.getTime() - TRAFFIC_WINDOW_MINUTES * 60_000);
    const keys = deploymentIds.flatMap((id) =>
      TRAFFIC_METRICS.map((metric) => `${id}:${metric}`),
    );
    const rows = await this.#options.db
      .select({
        key: metricsSamples.key,
        total: sql<number>`sum(${metricsSamples.value})::double precision`,
        peak: sql<number>`max(${metricsSamples.value})::double precision`,
      })
      .from(metricsSamples)
      .where(
        and(
          eq(metricsSamples.kind, "forge-container"),
          eq(metricsSamples.intervalSeconds, 30),
          inArray(metricsSamples.key, keys),
          gte(metricsSamples.ts, since),
        ),
      )
      .groupBy(metricsSamples.key);

    for (const row of rows) {
      const index = row.key.indexOf(":");
      const id = row.key.slice(0, index);
      const metric = row.key.slice(index + 1);
      const entry = traffic.get(id) ?? {
        requests: 0,
        errors5xx: 0,
        p95Ms: null,
      };
      if (metric === "requests.count") entry.requests = Number(row.total);
      if (metric === "requests.5xx") entry.errors5xx = Number(row.total);
      if (metric === "request.duration_ms.p95") entry.p95Ms = Number(row.peak);
      traffic.set(id, entry);
    }
    return traffic;
  }
}
