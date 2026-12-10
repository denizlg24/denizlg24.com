import {
  type PicronJob,
  type PicronRun,
  picronErrorSchema,
  picronJobSchema,
  picronJwtClaimsSchema,
  picronListSchema,
  picronLoginSchema,
  picronRunSchema,
} from "@repo/schemas/platform";

export type { PicronJob, PicronRun };

export class PicronError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PicronError";
  }
}

export class PicronUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Picron is unreachable");
    this.name = "PicronUnavailableError";
    this.cause = cause;
  }
}

export interface PicronJobInput {
  name: string;
  expression: string;
  timezone: string;
  enabled: boolean;
  timeout_ms: number;
  concurrency: "skip" | "allow";
  retry: { attempts: number; backoff_ms: number };
  resolver_url: string;
}

export interface PicronClient {
  upsertJob(externalId: string, input: PicronJobInput): Promise<PicronJob>;
  getJob(externalId: string): Promise<PicronJob | null>;
  /** Idempotent: a job picron does not have is not an error. */
  deleteJob(externalId: string): Promise<void>;
  /** `started` is false when picron skipped the run because one is in flight. */
  trigger(externalId: string): Promise<{ started: boolean }>;
  history(externalId: string, limit: number): Promise<PicronRun[]>;
  listExternalJobs(): Promise<PicronJob[]>;
}

export interface PicronClientOptions {
  baseUrl: () => Promise<string>;
  username: string;
  password: string;
  fetchImplementation?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
}

const TOKEN_FALLBACK_TTL_MS = 55 * 60 * 1_000;
const TOKEN_REFRESH_MARGIN_MS = 30_000;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function jwtExpiryMs(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  const claims = picronJwtClaimsSchema.safeParse(
    parseJson(Buffer.from(payload, "base64url").toString("utf8")),
  );
  return claims.success ? claims.data.exp * 1_000 : null;
}

function failure(status: number, text: string): PicronError {
  const body = picronErrorSchema.safeParse(parseJson(text));
  return new PicronError(
    body.success ? body.data.error : `Picron answered ${status}`,
    status,
  );
}

function isOk(status: number): boolean {
  return status >= 200 && status < 300;
}

export function createPicronClient(options: PicronClientOptions): PicronClient {
  const fetcher = options.fetchImplementation ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.requestTimeoutMs ?? 15_000;
  let cached: { token: string; expiresAt: number } | null = null;

  async function send(
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; text: string }> {
    const base = (await options.baseUrl()).replace(/\/+$/, "");
    try {
      const response = await fetcher(`${base}${path}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      throw new PicronUnavailableError(error);
    }
  }

  async function login(): Promise<string> {
    const { status, text } = await send("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: options.username,
        password: options.password,
      }),
    });
    if (!isOk(status)) throw failure(status, text);
    const parsed = picronLoginSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      throw new PicronError("Picron login returned no token", status);
    }
    const { token } = parsed.data;
    cached = {
      token,
      expiresAt:
        (jwtExpiryMs(token) ?? now() + TOKEN_FALLBACK_TTL_MS) -
        TOKEN_REFRESH_MARGIN_MS,
    };
    return token;
  }

  async function authed(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; text: string }> {
    const call = (token: string) => {
      const headers = new Headers(init.headers);
      headers.set("content-type", "application/json");
      headers.set("authorization", `Bearer ${token}`);
      return send(path, { ...init, headers });
    };
    const token =
      cached && cached.expiresAt > now() ? cached.token : await login();
    const first = await call(token);
    if (first.status !== 401) return first;
    cached = null;
    return call(await login());
  }

  async function expectOk(
    path: string,
    init: RequestInit = {},
  ): Promise<string> {
    const result = await authed(path, init);
    if (!isOk(result.status)) throw failure(result.status, result.text);
    return result.text;
  }

  const jobPath = (externalId: string) =>
    `/api/jobs/by-external-id/${encodeURIComponent(externalId)}`;

  return {
    async upsertJob(externalId, input) {
      const text = await expectOk(jobPath(externalId), {
        method: "PUT",
        body: JSON.stringify(input),
      });
      return picronJobSchema.parse(parseJson(text));
    },

    async getJob(externalId) {
      const result = await authed(jobPath(externalId));
      if (result.status === 404) return null;
      if (!isOk(result.status)) throw failure(result.status, result.text);
      return picronJobSchema.parse(parseJson(result.text));
    },

    async deleteJob(externalId) {
      const result = await authed(jobPath(externalId), { method: "DELETE" });
      if (result.status === 404) return;
      if (!isOk(result.status)) throw failure(result.status, result.text);
    },

    async trigger(externalId) {
      const result = await authed(`${jobPath(externalId)}/trigger`, {
        method: "POST",
      });
      if (result.status === 409) return { started: false };
      if (!isOk(result.status)) throw failure(result.status, result.text);
      return { started: true };
    },

    async history(externalId, limit) {
      const text = await expectOk(
        `${jobPath(externalId)}/history?limit=${limit}`,
      );
      return picronListSchema
        .parse(parseJson(text))
        .map((entry) => picronRunSchema.parse(entry));
    },

    async listExternalJobs() {
      const text = await expectOk("/api/jobs?external=1");
      return picronListSchema
        .parse(parseJson(text))
        .map((entry) => picronJobSchema.parse(entry));
    },
  };
}
