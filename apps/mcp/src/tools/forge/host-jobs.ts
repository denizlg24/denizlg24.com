import type { McpServer } from "@modelcontextprotocol/server";
import {
  createHostJobInputSchema,
  createHostWorkspaceInputSchema,
  hostJobIdSchema,
  hostJobListQuerySchema,
  hostJobTerminalInputSchema,
  hostPathSchema,
  hostWorkspaceIdSchema,
  moveHostJobInputSchema,
  signalHostJobInputSchema,
  updateHostJobInputSchema,
  updateHostJobQueueInputSchema,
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

const ROOT = "/api/host-jobs";
const MAX_TEXT = 60_000;

const job = z.object({ jobId: hostJobIdSchema.describe("Job id") });
const workspace = z.object({
  workspaceId: hostWorkspaceIdSchema.describe("Workspace name"),
});
const path = hostPathSchema.describe("Path inside the workspace");

/** The end of a long text, where a log's outcome is. */
function withTail(value: unknown): unknown {
  return isRecord(value) && typeof value.data === "string"
    ? {
        ...value,
        data: value.data.slice(-MAX_TEXT),
        truncated: value.truncated === true || value.data.length > MAX_TEXT,
      }
    : value;
}

export function registerForgeHostJobs(server: McpServer, api: Api) {
  defineActions(server, {
    name: "forge_jobs",
    title: "Forge: long jobs",
    description:
      "Queue of long commands on Forge: progress, logs, limits, and the files of their workspaces.",
    actions: {
      overview: action({
        description: "Processors, memory and disk: in use and free",
        readOnly: true,
        run: () => api.cloud.get(`${ROOT}/overview`),
      }),
      jobs: action({
        description: "Running, queued in order, then ended",
        input: z.object(hostJobListQuerySchema.shape),
        readOnly: true,
        run: (query) => api.cloud.get(`${ROOT}/jobs`, query),
      }),
      job: action({
        description: "Status, progress with its estimated end, usage, error",
        input: job,
        readOnly: true,
        run: ({ jobId }) => api.cloud.get(p`/api/host-jobs/jobs/${jobId}`),
      }),
      log: action({
        description:
          "The end of the log, or what follows byte `after`. `wait` holds on up to 20 s for new output",
        input: job.extend({
          after: z.number().int().nonnegative().optional(),
          wait: z.boolean().default(false),
        }),
        readOnly: true,
        run: async ({ jobId, after, wait }) =>
          mapResult(
            await api.cloud.get(p`/api/host-jobs/jobs/${jobId}/log`, {
              after,
              wait: wait ? "1" : "0",
            }),
            withTail,
          ),
      }),
      workspaces: action({
        description: "Folders that jobs run in",
        readOnly: true,
        run: () => api.cloud.get(`${ROOT}/workspaces`),
      }),
      files: action({
        description: "One directory of a workspace; its root without `path`",
        input: workspace.extend({ path: path.optional() }),
        readOnly: true,
        run: ({ workspaceId, path }) =>
          api.cloud.get(p`/api/host-jobs/workspaces/${workspaceId}/files`, {
            path,
          }),
      }),
      file: action({
        description: "The end of a text file in a workspace",
        input: workspace.extend({ path }),
        readOnly: true,
        run: async ({ workspaceId, path }) =>
          mapResult(
            await api.cloud.get(
              p`/api/host-jobs/workspaces/${workspaceId}/text`,
              { path },
            ),
            withTail,
          ),
      }),
      update: action({
        description:
          "Change limits, label, timeout or progress rule; a running job gets them at once",
        input: job.extend(updateHostJobInputSchema.shape),
        idempotent: true,
        run: ({ jobId, ...body }) =>
          api.cloud.patch(p`/api/host-jobs/jobs/${jobId}`, body),
      }),
      signal: action({
        description: "Interrupt (Ctrl-C), pause or resume a running job",
        input: job.extend(signalHostJobInputSchema.shape),
        destructive: true,
        run: ({ jobId, ...body }) =>
          api.cloud.post(p`/api/host-jobs/jobs/${jobId}/signal`, body),
      }),
      move: action({
        description: "Reorder a queued job",
        input: job.extend(moveHostJobInputSchema.shape),
        run: ({ jobId, ...body }) =>
          api.cloud.post(p`/api/host-jobs/jobs/${jobId}/move`, body),
      }),
      cancel: action({
        description: "Cancel a queued or running job",
        input: job,
        destructive: true,
        idempotent: true,
        run: ({ jobId }) =>
          api.cloud.post(p`/api/host-jobs/jobs/${jobId}/cancel`, {}),
      }),
      delete: action({
        description: "Delete an ended job and its log; its files stay",
        input: job,
        destructive: true,
        run: ({ jobId }) => api.cloud.delete(p`/api/host-jobs/jobs/${jobId}`),
      }),
      queue: action({
        description: "Pause or resume the queue; running jobs carry on",
        input: z.object(updateHostJobQueueInputSchema.shape),
        idempotent: true,
        run: (body) => api.cloud.put(`${ROOT}/queue`, body),
      }),
      workspace_create: action({
        description:
          "An empty folder, or a clone of a public https `repository`",
        input: z.object({
          workspaceId: workspace.shape.workspaceId,
          repository: createHostWorkspaceInputSchema.shape.repository,
        }),
        run: ({ workspaceId, repository }) =>
          api.cloud.post(`${ROOT}/workspaces`, { id: workspaceId, repository }),
      }),
      workspace_delete: action({
        description: "Delete a workspace and all its files",
        input: workspace,
        destructive: true,
        run: ({ workspaceId }) =>
          api.cloud.delete(p`/api/host-jobs/workspaces/${workspaceId}`),
      }),
    },
  });

  defineActions(server, {
    name: "forge_jobs_run",
    title: "Forge: run a long job",
    description:
      "Runs Bash on Forge with the Internet but no access to the host, its services or the LAN.",
    actions: {
      file_write: action({
        description: "Create or replace one text file",
        input: workspace.extend({ path, text: z.string() }),
        destructive: true,
        idempotent: true,
        run: async ({ workspaceId, path, text }) => {
          try {
            return await fromResponse(
              await api.cloud.raw(
                "PUT",
                p`/api/host-jobs/workspaces/${workspaceId}/file`,
                {
                  query: { path },
                  raw: text,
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
      submit: action({
        description:
          "Queue a command, run from the workspace's root. Ask for the cpus and memoryGb it needs",
        // The less common settings are named only: spelt out, they are most of
        // this tool's share of the compact surface. The daemon checks them.
        input: z.object({
          workspaceId: workspace.shape.workspaceId,
          command: createHostJobInputSchema.shape.command,
          cpus: createHostJobInputSchema.shape.cpus,
          memoryGb: createHostJobInputSchema.shape.memoryGb,
          settings: z
            .record(z.string(), z.json())
            .optional()
            .describe(
              "label, timeoutMinutes (1440), weight (100), progressRule {template, total}, resume, interactive, front",
            ),
        }),
        run: async ({ settings = {}, ...body }) => {
          const named = Object.keys(settings).find((key) => key in body);
          return named
            ? fail(400, `Give ${named} beside settings, not inside`)
            : api.cloud.post(`${ROOT}/jobs`, { ...settings, ...body });
        },
      }),
      retry: action({
        description: "Queue an ended job again",
        input: job,
        run: ({ jobId }) =>
          api.cloud.post(p`/api/host-jobs/jobs/${jobId}/retry`, {}),
      }),
      input: action({
        description: "Type into an interactive job: Enter is \\r",
        input: job.extend(hostJobTerminalInputSchema.shape),
        destructive: true,
        run: ({ jobId, ...body }) =>
          api.cloud.post(p`/api/host-jobs/jobs/${jobId}/input`, body),
      }),
    },
  });
}
