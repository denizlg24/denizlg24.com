import { buildUrl } from "@repo/cloud-ui/api-client";
import {
  ApiError,
  toApiError,
  toTransportError,
} from "@repo/cloud-ui/api-error";
import {
  type CreateHostJobInput,
  type CreateHostWorkspaceInput,
  type HostDirectory,
  type HostJob,
  type HostJobList,
  type HostJobListQuery,
  type HostJobLogPage,
  type HostJobsOverview,
  type HostTextFile,
  type HostWorkspaceCreated,
  type HostWorkspaceList,
  hostDirectorySchema,
  hostJobListSchema,
  hostJobLogPageSchema,
  hostJobSchema,
  hostJobsOverviewSchema,
  hostTextFileSchema,
  hostWorkspaceCreatedSchema,
  hostWorkspaceListSchema,
  type MoveHostJobInput,
  type SignalHostJobInput,
  type UpdateHostJobInput,
} from "@repo/schemas/cloud";
import type { z } from "zod";

const TIMEOUT_MS = 30_000;
/** The server holds a log read open for up to 20 s. */
const LOG_TIMEOUT_MS = 45_000;

interface Send {
  body?: object;
  file?: Blob;
  signal?: AbortSignal;
}

async function send(
  method: string,
  path: string,
  { body, file, signal }: Send = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(hostJobsUrl(path), {
      method,
      credentials: "include",
      cache: "no-store",
      signal,
      headers: file
        ? { "Content-Type": file.type || "application/octet-stream" }
        : body
          ? { "Content-Type": "application/json" }
          : undefined,
      body: file ?? (body ? JSON.stringify(body) : undefined),
    });
  } catch (error) {
    throw toTransportError(error);
  }
  if (!response.ok) throw await toApiError(response);
  return response;
}

async function json<T extends z.ZodType>(
  schema: T,
  method: string,
  path: string,
  init: Send = {},
): Promise<z.output<T>> {
  const response = await send(method, path, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...init,
  });
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) {
    throw new ApiError("BAD_RESPONSE", "Unexpected answer", response.status);
  }
  return parsed.data;
}

async function run(
  method: string,
  path: string,
  init: Send = {},
): Promise<void> {
  await send(method, path, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...init,
  });
}

export function hostJobsUrl(path: string): URL {
  return buildUrl(`/api/host-jobs/${path}`, undefined);
}

export function jobListPath(query: HostJobListQuery = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  return `jobs?${params}`;
}

const workspacePath = (id: string) => `workspaces/${encodeURIComponent(id)}`;

/** The raw bytes of a workspace file. */
export function filePath(
  workspaceId: string,
  path: string,
  download = false,
): string {
  return `${workspacePath(workspaceId)}/file?path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;
}

export const jobLogPath = (id: string) => `jobs/${id}/log/raw`;

export const hostJobs = {
  overview: (): Promise<HostJobsOverview> =>
    json(hostJobsOverviewSchema, "GET", "overview"),
  setPaused: (paused: boolean): Promise<HostJobsOverview> =>
    json(hostJobsOverviewSchema, "PUT", "queue", { body: { paused } }),

  jobs: (query: HostJobListQuery): Promise<HostJobList> =>
    json(hostJobListSchema, "GET", jobListPath(query)),
  job: (id: string): Promise<HostJob> =>
    json(hostJobSchema, "GET", `jobs/${encodeURIComponent(id)}`),
  create: (body: CreateHostJobInput): Promise<HostJob> =>
    json(hostJobSchema, "POST", "jobs", { body }),
  update: (id: string, body: UpdateHostJobInput): Promise<HostJob> =>
    json(hostJobSchema, "PATCH", `jobs/${id}`, { body }),
  remove: (id: string) => run("DELETE", `jobs/${id}`),
  cancel: (id: string): Promise<HostJob> =>
    json(hostJobSchema, "POST", `jobs/${id}/cancel`),
  retry: (id: string): Promise<HostJob> =>
    json(hostJobSchema, "POST", `jobs/${id}/retry`),
  move: (id: string, to: MoveHostJobInput["to"]): Promise<HostJob> =>
    json(hostJobSchema, "POST", `jobs/${id}/move`, { body: { to } }),
  signal: (
    id: string,
    signal: SignalHostJobInput["signal"],
  ): Promise<HostJob> =>
    json(hostJobSchema, "POST", `jobs/${id}/signal`, { body: { signal } }),
  input: (id: string, data: string) =>
    run("POST", `jobs/${id}/input`, { body: { data } }),
  /** `after` null starts near the end. */
  log: (
    id: string,
    after: number | null,
    signal: AbortSignal,
  ): Promise<HostJobLogPage> =>
    json(
      hostJobLogPageSchema,
      "GET",
      `jobs/${id}/log?${after === null ? "" : `after=${after}&`}wait=1`,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(LOG_TIMEOUT_MS)]),
      },
    ),

  workspaces: (): Promise<HostWorkspaceList> =>
    json(hostWorkspaceListSchema, "GET", "workspaces"),
  createWorkspace: (
    body: CreateHostWorkspaceInput,
  ): Promise<HostWorkspaceCreated> =>
    json(hostWorkspaceCreatedSchema, "POST", "workspaces", { body }),
  removeWorkspace: (id: string) => run("DELETE", workspacePath(id)),
  directory: (workspaceId: string, path: string): Promise<HostDirectory> =>
    json(
      hostDirectorySchema,
      "GET",
      `${workspacePath(workspaceId)}/files?path=${encodeURIComponent(path)}`,
    ),
  text: (workspaceId: string, path: string): Promise<HostTextFile> =>
    json(
      hostTextFileSchema,
      "GET",
      `${workspacePath(workspaceId)}/text?path=${encodeURIComponent(path)}`,
    ),
  /** No deadline: an upload takes as long as its file. */
  upload: async (workspaceId: string, path: string, file: File) => {
    await send("PUT", filePath(workspaceId, path), { file });
  },
  removeFile: (workspaceId: string, path: string) =>
    run("DELETE", filePath(workspaceId, path)),
  raw: (path: string, signal?: AbortSignal) => send("GET", path, { signal }),
};

const ROOT = "/jobs";

export const jobRoutes = {
  root: ROOT,
  new: ({ from, workspace }: { from?: string; workspace?: string } = {}) => {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (workspace) params.set("workspace", workspace);
    return params.size > 0 ? `${ROOT}/new?${params}` : `${ROOT}/new`;
  },
  job: (id: string) => `${ROOT}/${encodeURIComponent(id)}`,
  workspace: (id: string) => `${ROOT}/workspaces/${encodeURIComponent(id)}`,
};
