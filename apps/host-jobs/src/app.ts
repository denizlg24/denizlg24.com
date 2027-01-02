import { timingSafeEqual } from "node:crypto";
import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  createHostJobInputSchema,
  createHostWorkspaceInputSchema,
  type HostJobsError,
  type HostJobsOverview,
  hostJobListQuerySchema,
  hostJobTerminalInputSchema,
  hostPathSchema,
  moveHostJobInputSchema,
  signalHostJobInputSchema,
  updateHostJobInputSchema,
  updateHostJobQueueInputSchema,
} from "@repo/schemas/cloud";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { AgentError } from "./errors";
import {
  listDirectory,
  openInside,
  readText,
  removeInside,
  writeInside,
} from "./files";
import { readLogPage } from "./log";
import type { Queue } from "./queue";
import type { JobStore } from "./store";
import type { Workspaces } from "./workspaces";

/** Below the 100 s at which Cloudflare gives up on a quiet request. */
const WAIT_MS = 20_000;

export interface Services {
  store: JobStore;
  queue: Queue;
  workspaces: Workspaces;
  capacity: { cpus: number; memoryGb: number };
  memoryAvailable: () => Promise<number | null>;
  log: (message: string, error: unknown) => void;
}

/** What Linux could give to new processes; null on another system. */
export async function hostMemoryAvailable(): Promise<number | null> {
  const text = await readFile("/proc/meminfo", "utf8").catch(() => "");
  const match = /^MemAvailable:\s+(\d+) kB$/m.exec(text);
  return match ? Number(match[1]) * 1024 : null;
}

function tokenMatches(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function body<S extends z.ZodType>(
  context: Context,
  schema: S,
): Promise<z.output<S>> {
  return schema.parse(await context.req.json().catch(() => null));
}

const logQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().optional(),
  wait: z.enum(["0", "1"]).default("0"),
});

const pathOf = (context: Context) =>
  hostPathSchema.parse(context.req.query("path"));

const attachment = (name: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

const IMAGES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function createApp(
  services: Services,
  options: { token: string; version: string },
) {
  const { store, queue, workspaces, capacity } = services;
  const app = new Hono();

  app.get("/healthz", (context) =>
    context.json({
      service: "host-jobs",
      status: "ok",
      version: options.version,
    }),
  );

  app.use("*", async (context, next) => {
    const header = context.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!tokenMatches(presented, options.token)) {
      throw new AgentError(401, "UNAUTHORIZED", "A valid token is required");
    }
    return next();
  });
  app.notFound((context) =>
    context.json<HostJobsError>(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      404,
    ),
  );
  app.onError((error, context) => {
    const answer = (
      status: AgentError["status"] | 500,
      code: string,
      message: string,
    ) => context.json<HostJobsError>({ error: { code, message } }, status);
    if (error instanceof AgentError) {
      return answer(error.status, error.code, error.message);
    }
    if (error instanceof z.ZodError) {
      const issue = error.issues[0];
      return answer(
        400,
        "INVALID_INPUT",
        [issue?.path.join("."), issue?.message].filter(Boolean).join(": ") ||
          "Invalid input",
      );
    }
    services.log(`${context.req.method} ${context.req.path}`, error);
    return answer(500, "INTERNAL", "Job daemon error");
  });

  const overview = async (): Promise<HostJobsOverview> => {
    const { bavail, blocks, bsize } = await statfs(store.root);
    const reserved = queue.reserved();
    return {
      version: options.version,
      paused: queue.paused,
      running: store.running().length,
      queued: store.queued().length,
      cpus: { total: capacity.cpus, reserved: reserved.cpus },
      memoryGb: { total: capacity.memoryGb, reserved: reserved.memoryGb },
      hostMemoryAvailableBytes: await services.memoryAvailable(),
      disk: { freeBytes: bavail * bsize, totalBytes: blocks * bsize },
    };
  };
  app.get("/overview", async (context) => context.json(await overview()));
  app.put("/queue", async (context) => {
    const { paused } = await body(context, updateHostJobQueueInputSchema);
    await queue.setPaused(paused);
    return context.json(await overview());
  });

  app.get("/jobs", (context) => {
    const { workspaceId, status, limit, offset } = hostJobListQuerySchema.parse(
      context.req.query(),
    );
    const found = store
      .list()
      .filter(
        (job) =>
          (!workspaceId || job.workspaceId === workspaceId) &&
          (!status || job.status === status),
      );
    return context.json({
      jobs: found.slice(offset, offset + limit).map((job) => queue.view(job)),
      total: found.length,
    });
  });
  app.post("/jobs", async (context) =>
    context.json(
      queue.view(
        await queue.submit(await body(context, createHostJobInputSchema)),
      ),
      201,
    ),
  );
  app.get("/jobs/:id", (context) =>
    context.json(queue.view(queue.require(context.req.param("id")))),
  );
  app.patch("/jobs/:id", async (context) =>
    context.json(
      queue.view(
        await queue.update(
          context.req.param("id"),
          await body(context, updateHostJobInputSchema),
        ),
      ),
    ),
  );
  app.delete("/jobs/:id", async (context) => {
    await queue.remove(context.req.param("id"));
    return context.body(null, 204);
  });
  app.post("/jobs/:id/cancel", async (context) =>
    context.json(queue.view(await queue.cancel(context.req.param("id")))),
  );
  app.post("/jobs/:id/retry", async (context) =>
    context.json(queue.view(await queue.retry(context.req.param("id"))), 201),
  );
  app.post("/jobs/:id/move", async (context) => {
    const { to } = await body(context, moveHostJobInputSchema);
    return context.json(
      queue.view(await queue.move(context.req.param("id"), to)),
    );
  });
  app.post("/jobs/:id/signal", async (context) => {
    const { signal } = await body(context, signalHostJobInputSchema);
    return context.json(
      queue.view(await queue.signal(context.req.param("id"), signal)),
    );
  });
  app.post("/jobs/:id/input", async (context) => {
    const { data } = await body(context, hostJobTerminalInputSchema);
    await queue.input(context.req.param("id"), data);
    return context.json({ ok: true });
  });
  app.get("/jobs/:id/log", async (context) => {
    const { id } = queue.require(context.req.param("id"));
    const { after, wait } = logQuerySchema.parse(context.req.query());
    return context.json(
      await readLogPage({
        path: join(store.directory(id), "log"),
        after,
        waitMs: wait === "1" ? WAIT_MS : 0,
        ended: () => {
          const status = store.get(id)?.status;
          return status !== "queued" && status !== "running";
        },
        signal: context.req.raw.signal,
      }),
    );
  });
  app.get("/jobs/:id/log/raw", async (context) => {
    const { id } = queue.require(context.req.param("id"));
    const file = Bun.file(join(store.directory(id), "log"));
    return new Response((await file.exists()) ? file : "", {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": attachment(`job-${id.slice(0, 8)}.log`),
        "x-content-type-options": "nosniff",
      },
    });
  });

  app.get("/workspaces", async (context) =>
    context.json({ workspaces: await workspaces.list() }),
  );
  app.post("/workspaces", async (context) =>
    context.json(
      await workspaces.create(
        await body(context, createHostWorkspaceInputSchema),
      ),
      201,
    ),
  );
  app.delete("/workspaces/:id", async (context) => {
    await workspaces.remove(context.req.param("id"));
    return context.body(null, 204);
  });
  const rootOf = (context: Context) =>
    workspaces.require(context.req.param("id") ?? "");
  app.get("/workspaces/:id/files", async (context) => {
    const path = context.req.query("path");
    return context.json(
      await listDirectory(rootOf(context), path ? pathOf(context) : ""),
    );
  });
  app.get("/workspaces/:id/text", async (context) =>
    context.json(await readText(rootOf(context), pathOf(context))),
  );
  app.get("/workspaces/:id/file", async (context) => {
    const path = pathOf(context);
    const handle = await openInside(rootOf(context), path);
    const { size } = await handle.stat();
    const name = path.split("/").at(-1) ?? "file";
    const image = IMAGES[name.split(".").at(-1)?.toLowerCase() ?? ""];
    // A job may still append: no more than the length announced.
    const stream =
      size > 0 ? handle.createReadStream({ start: 0, end: size - 1 }) : null;
    if (!stream) await handle.close();
    return new Response(
      stream && (Readable.toWeb(stream) as ReadableStream<Uint8Array>),
      {
        headers: {
          "content-type": image ?? "application/octet-stream",
          "content-length": String(size),
          "x-content-type-options": "nosniff",
          ...(image && context.req.query("download") !== "1"
            ? {}
            : { "content-disposition": attachment(name) }),
        },
      },
    );
  });
  app.put("/workspaces/:id/file", async (context) => {
    await writeInside(rootOf(context), pathOf(context), context.req.raw.body);
    return context.body(null, 204);
  });
  app.delete("/workspaces/:id/file", async (context) => {
    await removeInside(rootOf(context), pathOf(context));
    return context.body(null, 204);
  });

  return app;
}
