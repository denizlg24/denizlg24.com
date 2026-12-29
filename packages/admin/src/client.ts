/**
 * AdminClient — the data-access seam shared admin feature components depend on.
 *
 * Components never fetch directly; they call an injected `AdminClient`. Each app
 * supplies one via `createAdminClient` with its own transport config:
 *   - desktop: Tauri `platformFetch` + Bearer token
 *   - web: native `fetch` against same-origin `/api/admin` + session cookie
 *
 * Unlike the desktop `denizApi` (which returns `T | AuthError | ApiError`), this
 * transport THROWS `AdminApiError` on failure so shared components use plain
 * try/catch. The union-handling stays an adapter-internal detail.
 */

export class AdminApiError extends Error {
  readonly code: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AdminApiError";
    this.code = code;
    this.details = details;
  }
}

export interface AdminRequestOptions {
  signal?: AbortSignal;
}

export interface AdminUploadFileOptions extends AdminRequestOptions {
  method?: "POST" | "PUT";
}

export interface AdminRawInit {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

export interface AdminClient {
  /** Browser navigation to an endpoint, using this transport's configured host. */
  endpointUrl?(endpoint: string): string;
  get<T>(endpoint: string, options?: AdminRequestOptions): Promise<T>;
  post<T>(
    endpoint: string,
    body?: unknown,
    options?: AdminRequestOptions,
  ): Promise<T>;
  put<T>(
    endpoint: string,
    body?: unknown,
    options?: AdminRequestOptions,
  ): Promise<T>;
  patch<T>(
    endpoint: string,
    body?: unknown,
    options?: AdminRequestOptions,
  ): Promise<T>;
  del<T>(endpoint: string, options?: AdminRequestOptions): Promise<T>;
  upload<T>(
    endpoint: string,
    formData: FormData,
    options?: AdminRequestOptions,
  ): Promise<T>;
  /**
   * Sends the file as the raw request body instead of a multipart part, so the
   * browser streams it off disk and the server can pipe it straight through.
   * `upload` materialises the whole file at both ends, which stops being
   * acceptable somewhere around a few hundred megabytes.
   */
  uploadFile<T>(
    endpoint: string,
    file: File,
    options?: AdminUploadFileOptions,
  ): Promise<T>;
  /** Escape hatch for streaming / binary responses. Throws on non-2xx, else returns the raw Response. */
  raw(endpoint: string, init?: AdminRawInit): Promise<Response>;
}

/** Structural fetch signature — looser than `typeof fetch` (no `preconnect`). */
export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface AdminTransportConfig {
  /** e.g. "/api/admin" (web) or "https://denizlg24.com/api/admin" (desktop). */
  baseUrl: string;
  /** Defaults to global fetch. Desktop passes Tauri's `platformFetch`. */
  fetchImpl?: FetchLike;
  /** Per-request auth/extra headers (e.g. Bearer token). Resolved at call time. */
  headers?: () => Record<string, string> | Promise<Record<string, string>>;
  /** "include" lets the browser send the session cookie cross-route. */
  credentials?: RequestCredentials;
}

/**
 * A non-JSON body is almost always an error page from something in front of the
 * app — a proxy 502/503, a Next error document — not a message written for a
 * reader. Splicing its first 180 characters into a toast printed `<!DOCTYPE
 * html><html lang="en"><head><meta charSet…` and buried the status that was the
 * only useful part, so only a short plain-text body is ever quoted.
 */
function nonJsonErrorMessage(fallback: string, body: string): string {
  const text = body.trim();
  if (!text || text.startsWith("<") || text.length > 180) return fallback;
  return `${fallback}: ${text}`;
}

/** `{ error: "…" }`, or the relayed services' `{ error: { code, message } }`. */
function errorText(error: unknown): string | null {
  if (typeof error === "string") return error;
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return null;
}

async function buildError(res: Response): Promise<AdminApiError> {
  const fallback = `Request failed with HTTP ${res.status}`;
  if (res.status === 401 || res.status === 403) {
    return new AdminApiError("Not authorized", res.status);
  }
  try {
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("application/json")) {
      const data = (await res.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      const message =
        (data && typeof data.message === "string" && data.message) ||
        (data && errorText(data.error)) ||
        (data && typeof data.title === "string" && data.title) ||
        fallback;
      return new AdminApiError(message, res.status, data ?? undefined);
    }
    return new AdminApiError(
      nonJsonErrorMessage(fallback, await res.text()),
      res.status,
    );
  } catch {
    return new AdminApiError(fallback, res.status);
  }
}

interface InternalRequest {
  body?: unknown;
  formData?: FormData;
  file?: File;
  signal?: AbortSignal;
}

export function createAdminClient(config: AdminTransportConfig): AdminClient {
  const fetchImpl = config.fetchImpl ?? fetch;
  const base = config.baseUrl.replace(/\/$/, "");

  async function resolveHeaders(
    extra?: Record<string, string>,
  ): Promise<Record<string, string>> {
    const provided = config.headers ? await config.headers() : {};
    return { ...provided, ...extra };
  }

  async function doRequest(
    method: string,
    endpoint: string,
    req: InternalRequest,
  ): Promise<Response> {
    const isJsonBody = !req.formData && !req.file && req.body !== undefined;
    const headers = await resolveHeaders(
      req.file
        ? {
            "content-type": req.file.type || "application/octet-stream",
            // The name cannot ride in the body any more, and a header must be
            // latin-1, so anything non-ASCII would throw on send.
            "x-upload-filename": encodeURIComponent(req.file.name),
          }
        : isJsonBody
          ? { "content-type": "application/json" }
          : undefined,
    );

    const res = await fetchImpl(`${base}/${endpoint}`, {
      method,
      headers,
      credentials: config.credentials,
      body:
        req.file ??
        req.formData ??
        (isJsonBody ? JSON.stringify(req.body) : undefined),
      signal: req.signal,
      // Polled endpoints send a byte-identical URL every tick, so anything the
      // browser is willing to reuse it will, and a surface that refreshes
      // itself would sit on a cached body forever.
      cache: "no-store",
    });

    if (!res.ok) throw await buildError(res);
    return res;
  }

  async function json<T>(
    method: string,
    endpoint: string,
    req: InternalRequest,
  ): Promise<T> {
    const res = await doRequest(method, endpoint, req);
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AdminApiError(
        `Non-JSON response (status ${res.status})`,
        res.status,
      );
    }
  }

  return {
    endpointUrl: (endpoint: string) => `${base}/${endpoint}`,
    get: <T>(endpoint: string, options?: AdminRequestOptions) =>
      json<T>("GET", endpoint, { signal: options?.signal }),
    post: <T>(
      endpoint: string,
      body?: unknown,
      options?: AdminRequestOptions,
    ) =>
      json<T>("POST", endpoint, { body: body ?? {}, signal: options?.signal }),
    put: <T>(endpoint: string, body?: unknown, options?: AdminRequestOptions) =>
      json<T>("PUT", endpoint, { body: body ?? {}, signal: options?.signal }),
    patch: <T>(
      endpoint: string,
      body?: unknown,
      options?: AdminRequestOptions,
    ) =>
      json<T>("PATCH", endpoint, { body: body ?? {}, signal: options?.signal }),
    del: <T>(endpoint: string, options?: AdminRequestOptions) =>
      json<T>("DELETE", endpoint, { signal: options?.signal }),
    upload: <T>(
      endpoint: string,
      formData: FormData,
      options?: AdminRequestOptions,
    ) => json<T>("POST", endpoint, { formData, signal: options?.signal }),
    uploadFile: <T>(
      endpoint: string,
      file: File,
      options?: AdminUploadFileOptions,
    ) =>
      json<T>(options?.method ?? "POST", endpoint, {
        file,
        signal: options?.signal,
      }),
    raw: (endpoint: string, init?: AdminRawInit) =>
      doRequest(init?.method ?? "GET", endpoint, {
        body: init?.body,
        signal: init?.signal,
      }),
  };
}
