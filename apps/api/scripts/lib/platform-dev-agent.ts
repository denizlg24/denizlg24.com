import { timingSafeEqual } from "node:crypto";

import type { DeploymentStatus } from "@repo/schemas/cloud";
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
import {
  type BuildLogSpec,
  buildLogTimeline,
  entryOffsetMs,
  OPEN_STATUSES,
} from "./platform-dev-build-log";

export interface DevDeployment extends BuildLogSpec {
  status: DeploymentStatus;
}

export interface DevAgentOptions {
  port: number;
  token: string;
  dockerSocket: string;
  lookupDeployment: (id: string) => Promise<DevDeployment | null>;
  log: (message: string) => void;
}

function tokenMatches(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The deploy agent as far as the console is concerned. Runtime logs and the
 * exec socket are the real agent's own code driven against the local docker
 * daemon, so a shell opened here behaves exactly as it will on Forge; only the
 * build log is invented (a finished deployment replays its whole log, an open
 * one is a fresh simulated build for every viewer). Every other route answers
 * `{}` and does nothing, as the previous stub did.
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

  const app = new Hono();
  app.get("/healthz", (context) => context.json({ status: "ok" }));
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
