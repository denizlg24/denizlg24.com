import { buildUrl } from "@repo/cloud-ui/api-client";
import { toApiError, toTransportError } from "@repo/cloud-ui/api-error";
import type { VivadoClient, VivadoRoutes } from "@repo/vivado-ui/host";

interface Send {
  body?: unknown;
  file?: File;
  signal?: AbortSignal;
}

/** No deadline of its own: log and terminal reads are held open by the server. */
async function send(
  method: string,
  path: string,
  { body, file, signal }: Send = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(buildUrl(`/api/vivado/${path}`, undefined), {
      method,
      credentials: "include",
      cache: "no-store",
      signal,
      headers: file
        ? { "Content-Type": file.type || "application/octet-stream" }
        : body !== undefined
          ? { "Content-Type": "application/json" }
          : undefined,
      body: file ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
  } catch (error) {
    throw toTransportError(error);
  }
  if (!response.ok) throw await toApiError(response);
  return response;
}

async function json<T>(method: string, path: string, init?: Send): Promise<T> {
  const text = await (await send(method, path, init)).text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const vivadoClient: VivadoClient = {
  get: (path, options) => json("GET", path, options),
  post: (path, body = {}, options) => json("POST", path, { body, ...options }),
  put: (path, body = {}, options) => json("PUT", path, { body, ...options }),
  patch: (path, body = {}, options) =>
    json("PATCH", path, { body, ...options }),
  del: (path, options) => json("DELETE", path, options),
  raw: (path, options) => send("GET", path, options),
  uploadFile: (path, file, { method, signal }) =>
    json(method, path, { file, signal }),
};

const ROOT = "/vivado";

export const vivadoRoutes: VivadoRoutes = {
  root: ROOT,
  newProject: `${ROOT}/new`,
  project: (projectId) => `${ROOT}/projects/${encodeURIComponent(projectId)}`,
  job: (jobId) => `${ROOT}/jobs/${encodeURIComponent(jobId)}`,
  terminals: (terminalId) =>
    terminalId
      ? `${ROOT}/terminals?terminal=${encodeURIComponent(terminalId)}`
      : `${ROOT}/terminals`,
};
