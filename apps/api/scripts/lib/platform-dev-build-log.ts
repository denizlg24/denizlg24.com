import type { DeploymentStatus } from "@repo/schemas/cloud";

export interface BuildLogSpec {
  id: string;
  site: string;
  kind: string;
  gitRef: string;
  gitSha: string;
  status: DeploymentStatus;
  error: string | null;
}

export interface TimedLine {
  atMs: number;
  line: string;
}

export const OPEN_STATUSES: ReadonlySet<DeploymentStatus> = new Set([
  "queued",
  "building",
  "deploying",
]);

/** Where in the timeline an open deployment is when someone starts watching. */
const OPEN_ENTRY_MS: Partial<Record<DeploymentStatus, number>> = {
  queued: 0,
  building: 9_000,
  deploying: 24_000,
};

export function entryOffsetMs(status: DeploymentStatus): number {
  return OPEN_ENTRY_MS[status] ?? Number.POSITIVE_INFINITY;
}

/**
 * A believable build, about 32 seconds long, in the agent's own voice: its
 * `[forge]` lines around BuildKit's `#n` steps and the framework's output.
 * Deterministic in the spec, so the stored log of a finished run never changes.
 */
export function buildLogTimeline(spec: BuildLogSpec): TimedLine[] {
  const id8 = spec.id.slice(0, 8);
  const sha8 = spec.gitSha.slice(0, 8);
  const tag = `forge/${spec.site}:${sha8}-${id8}`;
  const failedAt = spec.status === "failed" ? 22_000 : null;
  const cancelledAt = spec.status === "cancelled" ? 15_000 : null;

  const steps: [number, string][] = [
    [0, `[forge] deployment ${id8} queued (${spec.kind})`],
    [4_000, `[forge] claimed by the agent; ${spec.kind} build starts`],
    [4_300, `[forge] cloning denizlg24/${spec.site}@${sha8} (${spec.gitRef})`],
    [4_900, `Cloning into '/srv/forge/build/${id8}/src'...`],
    [6_200, `[forge] resolved builder: dockerfile`],
    [6_400, `[forge] injected 5 environment variables as build secrets`],
    [7_000, `#1 [internal] load build definition from Dockerfile`],
    [7_100, `#1 transferring dockerfile: 1.91kB done`],
    [7_300, `#2 [internal] load metadata for docker.io/oven/bun:1.4.4-alpine`],
    [8_200, `#2 DONE 0.9s`],
    [8_400, `#3 [internal] load .dockerignore`],
    [8_500, `#3 DONE 0.0s`],
    [9_000, `#4 [deps 1/3] COPY package.json bun.lock ./`],
    [9_200, `#4 CACHED`],
    [
      9_500,
      `#5 [deps 2/3] RUN --mount=type=cache,target=/root/.bun bun install --frozen-lockfile`,
    ],
    [10_100, `#5 0.211 bun install v1.4.4`],
    [11_400, `#5 1.502 + next@16.3.0`],
    [11_500, `#5 1.503 + react@19.2.4`],
    [11_600, `#5 1.504 + hono@4.13.17`],
    [12_900, `#5 2.771 412 packages installed [2.55s]`],
    [13_000, `#5 DONE 3.0s`],
    [13_400, `#6 [build 1/2] COPY . .`],
    [13_900, `#6 DONE 0.4s`],
    [14_200, `#7 [build 2/2] RUN bun run build`],
    [15_100, `#7 0.9  ▲ Next.js 16.3.0`],
    [15_300, `#7 1.1    Creating an optimized production build ...`],
    [21_800, `#7 7.6  ✓ Compiled successfully in 6.3s`],
    [22_000, `#7 7.8    Running TypeScript ...`],
  ];
  const tail: [number, string][] = [
    [23_100, `#7 8.9    Collecting page data ...`],
    [24_000, `#7 9.8  ✓ Generating static pages (12/12)`],
    [24_300, `#7 10.1 Route (app)                 Size  First Load JS`],
    [24_400, `#7 10.1 ┌ ○ /                      4.1 kB         112 kB`],
    [24_500, `#7 10.1 └ ƒ /api/healthz            142 B         101 kB`],
    [24_800, `#7 DONE 10.6s`],
    [25_200, `#8 exporting to image`],
    [26_900, `#8 exporting layers 1.6s done`],
    [27_100, `#8 naming to ${tag} done`],
    [27_300, `[forge] build finished in 22.3s; image 184 MB`],
    [27_800, `[forge] starting container on an allocated port`],
    [28_900, `[forge] waiting for the health check GET /api/healthz`],
    [30_100, `[forge] health check passed on attempt 2`],
    [31_000, `[forge] route published; draining the previous deployment`],
    [32_000, `[forge] deployment ${id8} is ready`],
  ];

  const lines: TimedLine[] = [];
  for (const [atMs, line] of steps) {
    if (cancelledAt !== null && atMs > cancelledAt) break;
    if (failedAt !== null && atMs > failedAt) break;
    lines.push({ atMs, line });
  }
  if (cancelledAt !== null) {
    lines.push({ atMs: cancelledAt + 300, line: "[forge] build cancelled" });
    return lines;
  }
  if (failedAt !== null) {
    lines.push({
      atMs: failedAt + 400,
      line: `#7 ERROR: process "/bin/sh -c bun run build" did not complete successfully: exit code: 1`,
    });
    lines.push({
      atMs: failedAt + 500,
      line: `[forge] deployment ${id8} failed: ${spec.error ?? "build failed: exit code 1"}`,
    });
    return lines;
  }
  for (const [atMs, line] of tail) lines.push({ atMs, line });
  if (spec.status === "superseded") {
    lines.push({
      atMs: 33_000,
      line: `[forge] superseded by a newer production deployment`,
    });
  }
  return lines;
}
