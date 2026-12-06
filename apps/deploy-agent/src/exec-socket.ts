import {
  type AgentExecQuery,
  agentExecQuerySchema,
  EXEC_CLOSE,
  type ExecServerFrame,
  execClientFrameSchema,
  execContainerIdSchema,
} from "@repo/schemas/cloud";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";

import { bearerToken, tokensMatch } from "./auth";
import {
  DEFAULT_SHELL_COMMAND,
  type DockerExecClient,
  type ExecSession,
} from "./container-exec";
import {
  ForgeContainerNotFoundError,
  type ForgeDockerContainer,
} from "./docker";

export interface ExecSocketLimits {
  maxSessions: number;
  maxSessionsPerContainer: number;
  idleMs: number;
  lifetimeMs: number;
  maxInputBytes: number;
  maxBufferedOutputBytes: number;
}

export const DEFAULT_EXEC_LIMITS: ExecSocketLimits = {
  maxSessions: 8,
  maxSessionsPerContainer: 2,
  idleMs: 15 * 60_000,
  lifetimeMs: 2 * 60 * 60_000,
  maxInputBytes: 64 * 1_024,
  maxBufferedOutputBytes: 4 * 1_024 * 1_024,
};

export interface ExecSocketData {
  id: string;
  container: ForgeDockerContainer;
  command: string[];
  cols: number | undefined;
  rows: number | undefined;
  session: ExecSession | null;
  pending: Uint8Array[];
  pendingBytes: number;
  ended: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  lifetimeTimer: ReturnType<typeof setTimeout> | null;
}

export interface ExecSocketOptions {
  token: string;
  /** Resolves only containers a Forge deployment owns, which is the whole boundary. */
  resolveContainer: (reference: string) => Promise<ForgeDockerContainer>;
  exec: Pick<DockerExecClient, "open">;
  limits?: Partial<ExecSocketLimits>;
  logger: {
    info: (message: string, fields?: Record<string, unknown>) => void;
    error: (message: string, fields?: Record<string, unknown>) => void;
  };
}

const EXEC_PATH = /^\/containers\/([^/]+)\/exec$/;

function refuse(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function sendFrame(
  socket: ServerWebSocket<ExecSocketData>,
  frame: ExecServerFrame,
): void {
  if (socket.readyState === 1) socket.send(JSON.stringify(frame));
}

function parseQuery(url: URL): AgentExecQuery | null {
  const commands = url.searchParams.getAll("command");
  const parsed = agentExecQuerySchema.safeParse({
    deployment: url.searchParams.get("deployment") ?? undefined,
    command: commands.length > 0 ? commands : undefined,
    cols: url.searchParams.get("cols") ?? undefined,
    rows: url.searchParams.get("rows") ?? undefined,
  });
  return parsed.success ? parsed.data : null;
}

/**
 * `GET /containers/:id/exec` as a WebSocket. Authenticated like every other
 * agent route, and narrower than they are: it only ever resolves a container
 * through the Forge label filter, so platform, observability and DR containers
 * answer 404 whatever id is asked for.
 */
export function createExecSocket(options: ExecSocketOptions) {
  const limits: ExecSocketLimits = {
    ...DEFAULT_EXEC_LIMITS,
    ...options.limits,
  };
  const live = new Set<ServerWebSocket<ExecSocketData>>();
  const reserved = new Map<string, number>();
  let reservedTotal = 0;

  function reserve(containerId: string): boolean {
    if (
      reservedTotal >= limits.maxSessions ||
      (reserved.get(containerId) ?? 0) >= limits.maxSessionsPerContainer
    ) {
      return false;
    }
    reservedTotal += 1;
    reserved.set(containerId, (reserved.get(containerId) ?? 0) + 1);
    return true;
  }

  function release(containerId: string): void {
    reservedTotal -= 1;
    const next = (reserved.get(containerId) ?? 1) - 1;
    if (next <= 0) reserved.delete(containerId);
    else reserved.set(containerId, next);
  }

  function armIdle(socket: ServerWebSocket<ExecSocketData>): void {
    if (socket.data.idleTimer) clearTimeout(socket.data.idleTimer);
    socket.data.idleTimer = setTimeout(
      () => socket.close(EXEC_CLOSE.idle, "Idle timeout"),
      limits.idleMs,
    );
  }

  function end(socket: ServerWebSocket<ExecSocketData>): void {
    const data = socket.data;
    if (data.ended) return;
    data.ended = true;
    if (data.idleTimer) clearTimeout(data.idleTimer);
    if (data.lifetimeTimer) clearTimeout(data.lifetimeTimer);
    data.session?.close();
    data.pending = [];
    live.delete(socket);
    release(data.container.id);
    options.logger.info("exec session ended", {
      session: data.id,
      containerId: data.container.id,
      deploymentId: data.container.deploymentId,
    });
  }

  const websocket: WebSocketHandler<ExecSocketData> = {
    async open(socket) {
      const data = socket.data;
      live.add(socket);
      armIdle(socket);
      data.lifetimeTimer = setTimeout(
        () => socket.close(EXEC_CLOSE.lifetime, "Session time limit"),
        limits.lifetimeMs,
      );
      try {
        const command =
          data.command.length > 0 ? data.command : [...DEFAULT_SHELL_COMMAND];
        const session = await options.exec.open({
          containerId: data.container.id,
          command,
          cols: data.cols,
          rows: data.rows,
          onData: (chunk) => {
            if (socket.readyState !== 1) return;
            if (socket.getBufferedAmount() > limits.maxBufferedOutputBytes) {
              socket.close(EXEC_CLOSE.backpressure, "Client is not keeping up");
              return;
            }
            socket.send(chunk);
            armIdle(socket);
          },
          onClose: (code) => {
            sendFrame(socket, { t: "exit", code });
            if (socket.readyState === 1) socket.close(1000, "Process exited");
          },
        });
        if (data.ended) {
          session.close();
          return;
        }
        data.session = session;
        sendFrame(socket, { t: "ready", command });
        for (const chunk of data.pending) session.write(chunk);
        data.pending = [];
        data.pendingBytes = 0;
      } catch (error) {
        options.logger.error("exec start failed", {
          session: data.id,
          containerId: data.container.id,
          error: error instanceof Error ? error.message : String(error),
        });
        sendFrame(socket, { t: "error", message: "Could not start a shell" });
        socket.close(1011, "Could not start a shell");
      }
    },
    message(socket, message) {
      const data = socket.data;
      armIdle(socket);
      if (typeof message !== "string") {
        if (message.byteLength > limits.maxInputBytes) {
          socket.close(1009, "Input frame too large");
          return;
        }
        const chunk = Uint8Array.from(message);
        if (data.session) {
          data.session.write(chunk);
          return;
        }
        data.pendingBytes += chunk.byteLength;
        if (data.pendingBytes > limits.maxInputBytes) {
          socket.close(1009, "Too much input before the shell opened");
          return;
        }
        data.pending.push(chunk);
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(message);
      } catch {
        socket.close(1008, "Invalid control frame");
        return;
      }
      const frame = execClientFrameSchema.safeParse(raw);
      if (!frame.success) {
        socket.close(1008, "Invalid control frame");
        return;
      }
      switch (frame.data.t) {
        case "resize":
          data.cols = frame.data.cols;
          data.rows = frame.data.rows;
          void data.session
            ?.resize(frame.data.cols, frame.data.rows)
            .catch(() => {});
          break;
        case "ping":
          sendFrame(socket, { t: "pong" });
          break;
        case "pong":
          break;
      }
    },
    close(socket) {
      end(socket);
    },
  };

  async function handle(
    request: Request,
    server: Server<ExecSocketData>,
  ): Promise<Response | undefined> {
    const url = new URL(request.url);
    const match = EXEC_PATH.exec(url.pathname);
    if (!match) {
      return refuse(404, "NOT_FOUND", "Unknown route");
    }
    const presented = bearerToken(
      request.headers.get("authorization") ?? undefined,
    );
    if (!presented || !tokensMatch(presented, options.token)) {
      return refuse(401, "UNAUTHORIZED", "Invalid agent token");
    }
    const reference = decodeURIComponent(match[1] ?? "");
    if (!execContainerIdSchema.safeParse(reference).success) {
      return refuse(400, "INVALID_CONTAINER_ID", "A container id is required");
    }
    const query = parseQuery(url);
    if (!query) {
      return refuse(400, "INVALID_REQUEST", "Invalid exec request");
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return refuse(426, "UPGRADE_REQUIRED", "A WebSocket upgrade is required");
    }

    let container: ForgeDockerContainer;
    try {
      container = await options.resolveContainer(reference);
    } catch (error) {
      if (error instanceof ForgeContainerNotFoundError) {
        return refuse(404, "NOT_FOUND", "Forge container was not found");
      }
      return refuse(502, "DOCKER_UNAVAILABLE", "Docker did not answer");
    }
    if (
      query.deployment !== undefined &&
      query.deployment !== container.deploymentId
    ) {
      return refuse(
        403,
        "DEPLOYMENT_MISMATCH",
        "Container is another deployment's",
      );
    }
    if (container.state !== "running") {
      return refuse(409, "NOT_RUNNING", "Container is not running");
    }
    if (!reserve(container.id)) {
      return refuse(429, "TOO_MANY_SESSIONS", "Too many open exec sessions");
    }
    const id = crypto.randomUUID();
    const upgraded = server.upgrade(request, {
      data: {
        id,
        container,
        command: query.command ?? [],
        cols: query.cols,
        rows: query.rows,
        session: null,
        pending: [],
        pendingBytes: 0,
        ended: false,
        idleTimer: null,
        lifetimeTimer: null,
      },
    });
    if (!upgraded) {
      release(container.id);
      return refuse(426, "UPGRADE_REQUIRED", "A WebSocket upgrade is required");
    }
    options.logger.info("exec session started", {
      session: id,
      containerId: container.id,
      deploymentId: container.deploymentId,
    });
    return undefined;
  }

  return {
    websocket,
    handle,
    matches: (request: Request): boolean =>
      EXEC_PATH.test(new URL(request.url).pathname),
    /** Hangs up every session, for shutdown. */
    closeAll: (): void => {
      for (const socket of live) socket.close(1001, "Agent shutting down");
    },
  };
}
