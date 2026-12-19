import { timingSafeEqual } from "node:crypto";
import { readFile, statfs } from "node:fs/promises";

import type {
  DeploymentKind,
  DeploymentStatus,
  ForgeFilesystem,
} from "@repo/schemas/cloud";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";

import { DockerExecClient } from "../../../deploy-agent/src/container-exec";
import {
  DockerClient,
  ForgeContainerNotFoundError,
} from "../../../deploy-agent/src/docker";
import {
  createExecSocket,
  type ExecSocketData,
} from "../../../deploy-agent/src/exec-socket";
import { HealthService } from "../../../deploy-agent/src/health";
import { HostCollector } from "../../../deploy-agent/src/host";
import { readHardware } from "../../../deploy-agent/src/host/hardware";
import { readNetwork } from "../../../deploy-agent/src/host/network";
import { ForgeTelemetry } from "../../../deploy-agent/src/telemetry";
import {
  type BuildLogSpec,
  buildLogTimeline,
  entryOffsetMs,
  OPEN_STATUSES,
} from "./platform-dev-build-log";

export interface DevDeployment extends BuildLogSpec {
  status: DeploymentStatus;
}

export interface DevRoute {
  deploymentId: string;
  projectSlug: string;
  kind: DeploymentKind;
  hostnames: string[];
  upstream: string;
}

export interface DevAgentOptions {
  port: number;
  token: string;
  dockerSocket: string;
  /** Reported as a filesystem beside `/`, since macOS has no /proc/mounts. */
  dataDir: string;
  /**
   * A directory shaped like the collector's `/var/lib/forge-hardware` (plus a
   * `net/` tree standing in for `/sys/class/net`) that `/hardware` is parsed
   * from. Its `collected.json` timestamp is replaced with the current time so
   * a checked-in fixture never reads as a dead collector.
   */
  hardwareDir: string;
  /**
   * Shaped like the network collector's `/var/lib/forge-network`; served as
   * `/network` with `collected.json` stamped now, as `hardwareDir` is.
   */
  networkDir: string;
  /** Caddy's routing table as the real agent would hold it for the live rows. */
  listRoutes: () => Promise<DevRoute[]>;
  lookupDeployment: (id: string) => Promise<DevDeployment | null>;
  log: (message: string) => void;
}

function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readFilesystem(mount: string): Promise<ForgeFilesystem> {
  const stats = await statfs(mount);
  const totalBytes = stats.blocks * stats.bsize;
  const freeBytes = stats.bavail * stats.bsize;
  const usedBytes = (stats.blocks - stats.bfree) * stats.bsize;
  const usable = usedBytes + freeBytes;
  return {
    mount,
    device: "dev",
    fstype: process.platform === "darwin" ? "apfs" : "local",
    totalBytes,
    usedBytes,
    freeBytes,
    usagePercent: usable > 0 ? (usedBytes / usable) * 100 : 0,
  };
}

/**
 * The deploy agent as far as the console is concerned. Runtime logs and the
 * exec socket are the real agent's own code driven against the local docker
 * daemon, so a shell opened here behaves exactly as it will on Forge; only the
 * build log is invented (a finished deployment replays its whole log, an open
 * one is a fresh simulated build for every viewer). Every other route answers
 * `{}` and does nothing, as the previous stub did. `/telemetry` is the real
 * `ForgeTelemetry` over the real host collector and docker client; where the
 * host has no /proc the filesystems are read with statfs instead.
 */
export function startDevAgent(options: DevAgentOptions) {
  const docker = new DockerClient({ socketPath: options.dockerSocket });
  const logger = {
    info: (message: string, fields?: Record<string, unknown>) =>
      options.log(`agent: ${message} ${JSON.stringify(fields ?? {})}`),
    error: (message: string, fields?: Record<string, unknown>) =>
      options.log(`agent error: ${message} ${JSON.stringify(fields ?? {})}`),
  };
  const execSocket = createExecSocket({
    token: options.token,
    resolveContainer: (reference) => docker.resolveForgeContainer(reference),
    exec: new DockerExecClient({
      socketPath: options.dockerSocket,
      logger: (message, fields) => logger.error(message, fields),
    }),
    logger,
  });

  const startedAt = Date.now();
  const health = new HealthService({
    docker,
    dockerDataRoot: options.dataDir,
    version: "platform-dev",
    queue: () => ({ running: 0, capacity: 1, deploymentIds: [] }),
    memoryHeadroomMb: 0,
    buildReserveMb: 0,
    startedAt,
  });
  const hostCollector = new HostCollector();
  const telemetry = new ForgeTelemetry({
    docker,
    health,
    host: {
      collect: async () => {
        const host = await hostCollector.collect();
        if (host.filesystems.length > 0) return host;
        const filesystems = await Promise.all(
          ["/", options.dataDir].map((mount) =>
            readFilesystem(mount).catch(() => null),
          ),
        );
        return {
          ...host,
          filesystems: filesystems.filter(
            (filesystem): filesystem is ForgeFilesystem => filesystem !== null,
          ),
        };
      },
    },
  });

  const app = new Hono();
  app.get("/healthz", async (context) => {
    const report = await health.check();
    return context.json(report, report.status === "unavailable" ? 503 : 200);
  });
  app.use("*", async (context, next) => {
    const header = context.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!tokenMatches(presented, options.token)) {
      return context.json(
        { error: { code: "UNAUTHORIZED", message: "Invalid agent token" } },
        401,
      );
    }
    return next();
  });

  app.get("/telemetry", async (context) =>
    context.json({ snapshot: await telemetry.snapshot() }),
  );

  app.get("/hardware", async (context) =>
    context.json({
      snapshot: await readHardware({
        dir: options.hardwareDir,
        nics: { root: `${options.hardwareDir}/net` },
        readText: async (path) => {
          const body = await readFile(path, "utf8");
          if (!path.endsWith("/collected.json")) return body;
          return JSON.stringify({
            ...JSON.parse(body),
            collectedAt: new Date().toISOString(),
          });
        },
      }),
    }),
  );

  app.get("/network", async (context) =>
    context.json({
      snapshot: await readNetwork({
        dir: options.networkDir,
        readText: async (path) => {
          const body = await readFile(path, "utf8");
          if (!path.endsWith("/collected.json")) return body;
          return JSON.stringify({
            ...JSON.parse(body),
            collectedAt: new Date().toISOString(),
          });
        },
      }),
    }),
  );

  app.get("/routes", async (context) =>
    context.json({ routes: await options.listRoutes() }),
  );

  app.get("/deployments/:id/logs", async (context) => {
    const deployment = await options.lookupDeployment(context.req.param("id"));
    if (!deployment) {
      return context.json(
        { error: { code: "NOT_FOUND", message: "No build log" } },
        404,
      );
    }
    const timeline = buildLogTimeline(deployment);
    const open = OPEN_STATUSES.has(deployment.status);
    const entry = open
      ? entryOffsetMs(deployment.status)
      : Number.POSITIVE_INFINITY;
    return streamSSE(context, async (stream) => {
      let aborted = false;
      stream.onAbort(() => {
        aborted = true;
      });
      const startedAt = Date.now() - (open ? entry : 0);
      for (const { atMs, line } of timeline) {
        if (open) {
          const wait = startedAt + atMs - Date.now();
          if (wait > 0) await stream.sleep(wait);
        }
        if (aborted) return;
        await stream.writeSSE({ data: line });
      }
      if (!aborted) await stream.writeSSE({ event: "end", data: "" });
    });
  });

  app.get("/containers/:id/logs", async (context) => {
    const requested = Number(context.req.query("tail") ?? 500);
    const tail = Number.isInteger(requested) ? requested : 500;
    const controller = new AbortController();
    context.req.raw.signal.addEventListener("abort", () => controller.abort(), {
      once: true,
    });
    let lines: AsyncGenerator<string>;
    try {
      const container = await docker.resolveForgeContainer(
        context.req.param("id"),
      );
      lines = docker.forgeContainerLogs(container, {
        tail,
        signal: controller.signal,
      });
    } catch (error) {
      if (error instanceof ForgeContainerNotFoundError) {
        return context.json(
          {
            error: {
              code: "NOT_FOUND",
              message: "Forge container was not found",
            },
          },
          404,
        );
      }
      return context.json(
        {
          error: {
            code: "DOCKER_UNAVAILABLE",
            message: "Docker did not answer",
          },
        },
        502,
      );
    }
    return streamSSE(context, async (stream) => {
      stream.onAbort(() => controller.abort());
      try {
        for await (const line of lines) {
          await stream.writeSSE({ event: "log", data: line });
        }
        if (!controller.signal.aborted) {
          await stream.writeSSE({ event: "end", data: "" });
        }
      } finally {
        controller.abort();
      }
    });
  });

  app.all("*", (context) => context.json({}));

  const server = Bun.serve<ExecSocketData>({
    port: options.port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch: (request, bunServer) =>
      execSocket.matches(request)
        ? execSocket.handle(request, bunServer)
        : app.fetch(request),
    websocket: execSocket.websocket,
  });
  return {
    port: server.port,
    stop: () => {
      execSocket.closeAll();
      server.stop(true);
    },
  };
}
