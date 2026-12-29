import { timingSafeEqual } from "node:crypto";
import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  createVivadoJobInputSchema,
  createVivadoProjectInputSchema,
  createVivadoTerminalInputSchema,
  isVivadoJobActive,
  moveVivadoJobInputSchema,
  pullVivadoProjectInputSchema,
  updateVivadoProjectInputSchema,
  updateVivadoQueueInputSchema,
  type VivadoError,
  vivadoJobListQuerySchema,
  vivadoPathSchema,
  vivadoTerminalInputSchema,
} from "@repo/schemas/cloud";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { listArtifacts } from "./artifacts";
import { TCL_CONTAINER } from "./containers";
import { AgentError } from "./errors";
import { resolveInside } from "./files";
import type { Git } from "./git";
import type { Jobs } from "./jobs";
import type { Workstation } from "./overview";
import type { Parts } from "./parts";
import type { Projects } from "./projects";
import { type Queue, readLogPage } from "./queue";
import type { JobStore } from "./store";
import type { Terminals } from "./terminals";

/** Below the 100 s at which Cloudflare gives up on a quiet request. */
const WAIT_MS = 20_000;

export interface Services {
  store: JobStore;
  queue: Queue;
  jobs: Jobs;
  projects: Projects;
  git: Git;
  parts: Parts;
  terminals: Terminals;
  workstation: Workstation;
  log: (message: string, error: unknown) => void;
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

const waitQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().optional(),
  wait: z.enum(["0", "1"]).default("0"),
});

function errorResponse(
  context: Context,
  error: unknown,
  log: Services["log"],
): Response {
  const answer = (
    status: AgentError["status"] | 500,
    code: string,
    message: string,
  ) => context.json<VivadoError>({ error: { code, message } }, status);
  if (error instanceof AgentError) {
    return answer(error.status, error.code, error.message);
  }
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    const path = issue?.path.join(".");
    return answer(
      400,
      "INVALID_INPUT",
      [path, issue?.message].filter(Boolean).join(": ") || "Invalid input",
    );
  }
  log(`${context.req.method} ${context.req.path}`, error);
  return answer(500, "INTERNAL", "Vivado agent error");
}

const attachment = (name: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

function archive(
  context: Context,
  name: string,
  command: string[],
  stdin = "",
): Response {
  const tar = Bun.spawn(command, {
    stdin: Buffer.from(stdin),
    stdout: "pipe",
    stderr: "ignore",
  });
  context.req.raw.signal.addEventListener("abort", () => tar.kill());
  return new Response(tar.stdout, {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": attachment(`${name}.tar.gz`),
    },
  });
}

async function jobArchive(
  context: Context,
  id: string,
  work: string,
): Promise<Response> {
  const artifacts = await listArtifacts(work);
  if (artifacts.length === 0) {
    throw new AgentError(404, "NOT_FOUND", "The job wrote no files");
  }
  return archive(
    context,
    `vivado-${id.slice(0, 8)}`,
    ["tar", "-czf", "-", "-C", work, "--null", "-T", "-"],
    artifacts.map((file) => file.path).join("\0"),
  );
}

function jobRoutes(services: Services, origin: "dashboard" | "shell") {
  const { store, queue, jobs } = services;
  const app = new Hono();

  app.get("/", (context) =>
    context.json(
      jobs.list(vivadoJobListQuerySchema.parse(context.req.query())),
    ),
  );

  app.post("/", async (context) => {
    const input = await body(
      context,
      createVivadoJobInputSchema.extend({
        /** The shell's `vivado` runs a script from where it was typed. */
        cwd: vivadoPathSchema.optional(),
      }),
    );
    const { cwd, ...job } = input;
    return context.json(await jobs.create(job, { origin, cwd }), 201);
  });

  app.get("/:id", (context) =>
    context.json(jobs.view(jobs.require(context.req.param("id")))),
  );

  app.post("/:id/cancel", async (context) =>
    context.json(jobs.view(await queue.cancel(context.req.param("id")))),
  );

  app.get("/:id/log", async (context) => {
    const { id } = jobs.require(context.req.param("id"));
    const { after, wait } = waitQuerySchema.parse(context.req.query());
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
  return app;
}

/**
 * What the shell container may do over its socket: use the queue and take
 * finished files. It shares no directory with the licensed side.
 */
export function createShellApp(services: Services) {
  const app = new Hono();
  const { jobs, store, terminals } = services;
  app.route("/jobs", jobRoutes(services, "shell"));
  app.get("/jobs/:id/archive", async (context) => {
    const { id, status } = jobs.require(context.req.param("id"));
    // Until it ends the job can still swap files under tar.
    if (isVivadoJobActive(status)) {
      throw new AgentError(409, "STILL_ACTIVE", "The job has not ended");
    }
    return jobArchive(context, id, join(store.directory(id), "work"));
  });
  app.get("/consoles", (context) =>
    context.json({
      consoles: terminals.list().filter(({ kind }) => kind === "tcl"),
    }),
  );
  app.get("/consoles/:id/archive", (context) => {
    const { id } = terminals.requireTcl(context.req.param("id"));
    return archive(context, `console-${id}`, [
      "docker",
      "exec",
      TCL_CONTAINER,
      "tar",
      "-czf",
      "-",
      "--exclude=.git",
      "--exclude=.Xil",
      "-C",
      `/work/${id}`,
      ".",
    ]);
  });
  app.onError((error, context) => errorResponse(context, error, services.log));
  return app;
}

export function createApp(
  services: Services,
  options: { token: string; version: string },
) {
  const { store, queue, jobs, projects, git, parts, terminals, workstation } =
    services;
  const app = new Hono();

  app.get("/healthz", (context) =>
    context.json({
      service: "vivado-agent",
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
  app.onError((error, context) => errorResponse(context, error, services.log));
  app.notFound((context) =>
    context.json<VivadoError>(
      { error: { code: "NOT_FOUND", message: "Not found" } },
      404,
    ),
  );

  app.get("/overview", async (context) =>
    context.json(await workstation.overview()),
  );
  app.put("/queue", async (context) => {
    const { paused } = await body(context, updateVivadoQueueInputSchema);
    await queue.setPaused(paused);
    return context.json(await workstation.overview());
  });
  app.get("/parts", async (context) => context.json(await parts.list()));
  app.get("/repositories", async (context) =>
    context.json(await git.listRepositories()),
  );

  app.get("/projects", async (context) =>
    context.json({ projects: await projects.list() }),
  );
  app.post("/projects", async (context) =>
    context.json(
      await projects.create(
        await body(context, createVivadoProjectInputSchema),
      ),
      201,
    ),
  );
  app.get("/projects/:id", async (context) =>
    context.json(await projects.get(context.req.param("id"))),
  );
  app.patch("/projects/:id", async (context) => {
    const { design } = await body(context, updateVivadoProjectInputSchema);
    return context.json(await projects.update(context.req.param("id"), design));
  });
  app.delete("/projects/:id", async (context) => {
    await projects.remove(context.req.param("id"));
    return context.body(null, 204);
  });
  app.post("/projects/:id/pull", async (context) => {
    const { ref } = await body(context, pullVivadoProjectInputSchema);
    return context.json(await projects.pull(context.req.param("id"), ref));
  });
  app.get("/projects/:id/branches", async (context) =>
    context.json(await projects.branches(context.req.param("id"))),
  );
  app.get("/projects/:id/files", async (context) =>
    context.json(await projects.files(context.req.param("id"))),
  );
  const pathOf = (context: Context) =>
    vivadoPathSchema.parse(context.req.query("path"));
  app.get("/projects/:id/file", async (context) =>
    context.text(
      await projects.readText(context.req.param("id"), pathOf(context)),
    ),
  );
  app.put("/projects/:id/file", async (context) =>
    context.json(
      await projects.write(
        context.req.param("id"),
        pathOf(context),
        context.req.raw,
      ),
    ),
  );
  app.delete("/projects/:id/file", async (context) => {
    await projects.removeFile(context.req.param("id"), pathOf(context));
    return context.body(null, 204);
  });

  app.route("/jobs", jobRoutes(services, "dashboard"));
  app.delete("/jobs/:id", async (context) => {
    await jobs.remove(context.req.param("id"));
    return context.body(null, 204);
  });
  app.post("/jobs/:id/retry", async (context) =>
    context.json(await jobs.retry(context.req.param("id")), 201),
  );
  app.post("/jobs/:id/move", async (context) => {
    const { to } = await body(context, moveVivadoJobInputSchema);
    return context.json(
      jobs.view(await queue.move(context.req.param("id"), to)),
    );
  });
  app.get("/jobs/:id/log/raw", (context) => {
    const { id } = jobs.require(context.req.param("id"));
    return new Response(Bun.file(join(store.directory(id), "log")), {
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": attachment(`vivado-${id.slice(0, 8)}.log`),
      },
    });
  });
  app.get("/jobs/:id/messages", async (context) =>
    context.json({
      messages: await queue.messages(jobs.require(context.req.param("id"))),
    }),
  );
  const workOf = (id: string) => join(store.directory(id), "work");
  app.get("/jobs/:id/artifacts", async (context) => {
    const { id } = jobs.require(context.req.param("id"));
    return context.json({ artifacts: await listArtifacts(workOf(id)) });
  });
  app.get("/jobs/:id/artifact", async (context) => {
    const { id } = jobs.require(context.req.param("id"));
    const path = pathOf(context);
    const target = await resolveInside(workOf(id), path);
    if (!(await stat(target)).isFile()) {
      throw new AgentError(404, "NOT_FOUND", "No such file");
    }
    const file = Bun.file(target);
    const download = context.req.query("download") === "1";
    return new Response(file, {
      headers: {
        "content-type": /\.(rpt|log|jou|csv|txt|tcl)$/i.test(path)
          ? "text/plain; charset=utf-8"
          : "application/octet-stream",
        "x-content-type-options": "nosniff",
        ...(download
          ? { "content-disposition": attachment(basename(path)) }
          : {}),
      },
    });
  });
  app.get("/jobs/:id/archive", async (context) => {
    const { id } = jobs.require(context.req.param("id"));
    return jobArchive(context, id, workOf(id));
  });

  app.get("/terminals", (context) =>
    context.json({ terminals: terminals.list() }),
  );
  app.post("/terminals", async (context) => {
    const input = await body(context, createVivadoTerminalInputSchema);
    let checkpoint: string | null = null;
    if (input.jobId) {
      const job = jobs.require(input.jobId);
      if (input.kind !== "tcl") {
        throw new AgentError(422, "WRONG_KIND", "Checkpoints open in Tcl");
      }
      input.projectId ??= job.project ?? undefined;
      const written = (await listArtifacts(workOf(job.id)))
        .filter((file) => file.path.endsWith(".dcp"))
        .sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
      if (!written[0]) {
        throw new AgentError(404, "NO_CHECKPOINT", "The job has no checkpoint");
      }
      checkpoint = `/jobs/${job.id}/work/${written[0].path}`;
    }
    if (input.projectId) {
      const exists = await projects
        .require(input.projectId)
        .then(() => true)
        .catch(() => false);
      if (!exists) {
        // A job's checkpoint still opens after its project is deleted.
        if (!checkpoint) {
          throw new AgentError(404, "NOT_FOUND", "No such project");
        }
        input.projectId = undefined;
      }
    }
    return context.json(await terminals.create(input, checkpoint), 201);
  });
  app.get("/terminals/:id", async (context) => {
    const { after, wait } = waitQuerySchema.parse(context.req.query());
    return context.json(
      await terminals.read(
        context.req.param("id"),
        after ?? 0,
        wait === "1" ? WAIT_MS : 0,
        context.req.raw.signal,
      ),
    );
  });
  app.post("/terminals/:id/input", async (context) => {
    await terminals.input(
      context.req.param("id"),
      await body(context, vivadoTerminalInputSchema),
    );
    return context.json({ ok: true });
  });
  app.delete("/terminals/:id", async (context) => {
    await terminals.close(context.req.param("id"));
    return context.body(null, 204);
  });

  return app;
}
