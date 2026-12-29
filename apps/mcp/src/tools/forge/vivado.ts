import type { McpServer } from "@modelcontextprotocol/server";
import {
  createVivadoJobInputSchema,
  createVivadoProjectInputSchema,
  moveVivadoJobInputSchema,
  pullVivadoProjectInputSchema,
  updateVivadoProjectInputSchema,
  updateVivadoQueueInputSchema,
  vivadoJobIdSchema,
  vivadoJobListQuerySchema,
  vivadoPathSchema,
  vivadoProjectIdSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import {
  type Api,
  action,
  defineActions,
  fail,
  fromResponse,
  isRecord,
  mapResult,
  p,
} from "../define";

const ROOT = "/api/vivado";
const MAX_TEXT = 60_000;

const projectId = vivadoProjectIdSchema.describe("Project name");
const jobId = vivadoJobIdSchema.describe("Job id");
const path = vivadoPathSchema.describe("Path inside the project or job");
const project = z.object({ projectId });
const job = z.object({ jobId });

/** The end of a long text: a report's or a log's verdict is there. */
function tail(text: string) {
  return {
    text: text.slice(-MAX_TEXT),
    truncated: text.length > MAX_TEXT,
  };
}

export function registerForgeVivado(server: McpServer, api: Api) {
  const readText = async (route: string, query: { path: string }) => {
    const response = await api.cloud.raw("GET", route, { query });
    if (!response.ok) return fromResponse(response);
    if (!/^text\//.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      return fail(415, "Not a text file");
    }
    return mapResult(await fromResponse(response), (value) =>
      isRecord(value) && typeof value.data === "string"
        ? tail(value.data)
        : value,
    );
  };

  defineActions(server, {
    name: "forge_vivado",
    title: "Forge: Vivado",
    description:
      "FPGA workstation on Forge: projects from git, the queue, jobs and their reports. One job runs at a time.",
    actions: {
      overview: action({
        description: "Version, licence, queue, disk and memory",
        readOnly: true,
        run: () => api.cloud.get(`${ROOT}/overview`),
      }),
      parts: action({
        description: "Installed FPGA parts whose name contains `match`",
        input: z.object({ match: z.string().min(3) }),
        readOnly: true,
        run: async ({ match }) =>
          mapResult(await api.cloud.get(`${ROOT}/parts`), (value) =>
            isRecord(value) && Array.isArray(value.parts)
              ? {
                  ...value,
                  parts: value.parts
                    .filter(
                      (part) =>
                        isRecord(part) &&
                        String(part.name).includes(match.toLowerCase()),
                    )
                    .slice(0, 50),
                }
              : value,
          ),
      }),
      projects: action({
        description: "Every project with its git state and last job",
        readOnly: true,
        run: () => api.cloud.get(`${ROOT}/projects`),
      }),
      project_files: action({
        description:
          "Files, candidate tops, and what the design's globs match, in compile order",
        input: project,
        readOnly: true,
        run: (args) =>
          api.cloud.get(p`/api/vivado/projects/${args.projectId}/files`),
      }),
      project_branches: action({
        description: "Branches and tags",
        input: project,
        readOnly: true,
        run: (args) =>
          api.cloud.get(p`/api/vivado/projects/${args.projectId}/branches`),
      }),
      project_file: action({
        description: "One source file as text",
        input: project.extend({ path }),
        readOnly: true,
        run: (args) =>
          readText(p`/api/vivado/projects/${args.projectId}/file`, {
            path: args.path,
          }),
      }),
      jobs: action({
        description: "Jobs, newest first",
        input: z.object(vivadoJobListQuerySchema.shape),
        readOnly: true,
        run: (query) => api.cloud.get(`${ROOT}/jobs`, query),
      }),
      job: action({
        description:
          "One job: status, stages, timing, utilization, power, rule checks",
        input: job,
        readOnly: true,
        run: (args) => api.cloud.get(p`/api/vivado/jobs/${args.jobId}`),
      }),
      job_messages: action({
        description: "Errors and warnings, folded, with file and line",
        input: job.extend({
          severity: z
            .enum(["error", "critical", "warning", "info"])
            .default("warning")
            .describe("Least severe to include"),
        }),
        readOnly: true,
        run: async ({ jobId, severity }) => {
          const order = ["error", "critical", "warning", "info"];
          const wanted = order.slice(0, order.indexOf(severity) + 1);
          return mapResult(
            await api.cloud.get(p`/api/vivado/jobs/${jobId}/messages`),
            (value) =>
              isRecord(value) && Array.isArray(value.messages)
                ? {
                    messages: value.messages
                      .filter(
                        (message) =>
                          isRecord(message) &&
                          wanted.includes(String(message.severity)),
                      )
                      .slice(0, 200),
                  }
                : value,
          );
        },
      }),
      job_log: action({
        description: "The end of the log",
        input: job,
        readOnly: true,
        run: async (args) =>
          mapResult(
            await api.cloud.get(p`/api/vivado/jobs/${args.jobId}/log`),
            (value) =>
              isRecord(value) && typeof value.data === "string"
                ? { ...tail(value.data), done: value.done }
                : value,
          ),
      }),
      job_artifacts: action({
        description: "Files the job wrote",
        input: job,
        readOnly: true,
        run: (args) =>
          api.cloud.get(p`/api/vivado/jobs/${args.jobId}/artifacts`),
      }),
      job_report: action({
        description: "One report or log the job wrote, as text",
        input: job.extend({ path }),
        readOnly: true,
        run: (args) =>
          readText(p`/api/vivado/jobs/${args.jobId}/artifact`, {
            path: args.path,
          }),
      }),
      job_cancel: action({
        description: "Cancel a queued or running job",
        input: job,
        destructive: true,
        idempotent: true,
        run: (args) =>
          api.cloud.post(p`/api/vivado/jobs/${args.jobId}/cancel`, {}),
      }),
      job_move: action({
        description: "Reorder a queued job",
        input: job.extend(moveVivadoJobInputSchema.shape),
        run: ({ jobId, ...body }) =>
          api.cloud.post(p`/api/vivado/jobs/${jobId}/move`, body),
      }),
      job_delete: action({
        description: "Delete a finished job and its files",
        input: job,
        destructive: true,
        run: (args) => api.cloud.delete(p`/api/vivado/jobs/${args.jobId}`),
      }),
      queue: action({
        description: "Pause or resume; a running job carries on",
        input: z.object(updateVivadoQueueInputSchema.shape),
        idempotent: true,
        run: (body) => api.cloud.put(`${ROOT}/queue`, body),
      }),
      project_create: action({
        description:
          "Clone `repository` (owner/name or URL), or start an empty project with only an id. Cloning goes on in the background: poll projects",
        input: z.object(createVivadoProjectInputSchema.shape),
        run: (body) => api.cloud.post(`${ROOT}/projects`, body),
      }),
      project_update: action({
        description: "Change design fields: top, part, globs, directives…",
        input: project.extend(updateVivadoProjectInputSchema.shape),
        idempotent: true,
        run: ({ projectId, ...body }) =>
          api.cloud.patch(p`/api/vivado/projects/${projectId}`, body),
      }),
      project_pull: action({
        description: "Fetch and fast-forward, or switch to `ref` first",
        input: project.extend(pullVivadoProjectInputSchema.shape),
        run: ({ projectId, ...body }) =>
          api.cloud.post(p`/api/vivado/projects/${projectId}/pull`, body),
      }),
      project_delete: action({
        description: "Delete a project and its files; its jobs stay",
        input: project,
        destructive: true,
        run: (args) =>
          api.cloud.delete(p`/api/vivado/projects/${args.projectId}`),
      }),
    },
  });

  defineActions(server, {
    name: "forge_vivado_run",
    title: "Forge: run Vivado",
    description:
      "Writes project sources and queues jobs on the FPGA workstation. A job runs on a copy of the project, without the Internet.",
    actions: {
      file_write: action({
        description: "Create or replace one text file in a project",
        input: project.extend({ path, text: z.string() }),
        destructive: true,
        idempotent: true,
        run: async (args) => {
          try {
            return await fromResponse(
              await api.cloud.raw(
                "PUT",
                p`/api/vivado/projects/${args.projectId}/file`,
                {
                  query: { path: args.path },
                  raw: args.text,
                  headers: { "content-type": "text/plain; charset=utf-8" },
                },
              ),
            );
          } catch (error) {
            return fail(
              null,
              error instanceof Error ? error.message : String(error),
            );
          }
        },
      }),
      job_submit: action({
        description:
          "Queue lint, sim, synth, impl, bitstream or script. `design` overrides the project's for this job",
        // Named only: spelt out, the design is most of the compact surface's
        // size budget. Vivado's own schema refuses a wrong one.
        input: z.object({
          ...createVivadoJobInputSchema.shape,
          design: z
            .record(z.string(), z.json())
            .optional()
            .describe("Fields as forge_vivado project_update takes them"),
        }),
        run: (body) => api.cloud.post(`${ROOT}/jobs`, body),
      }),
      job_retry: action({
        description: "Run a finished job again on the project as it is now",
        input: job,
        run: (args) =>
          api.cloud.post(p`/api/vivado/jobs/${args.jobId}/retry`, {}),
      }),
    },
  });
}
