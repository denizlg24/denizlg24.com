import {
  PLATFORM_API_PREFIX,
  PLATFORM_CALLER_HEADER,
  platformErrorResponseSchema,
} from "@repo/schemas/platform";
import type { z } from "zod";
import { getAccessToken } from "./auth/session";
import type { Settings } from "./config";
import { ApiError, CliError, messageOf } from "./errors";

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  ifMatch?: string;
  ifNoneMatch?: string;
  signal?: AbortSignal;
  /** Path is absolute on the API host instead of under /platform/v1. */
  raw?: boolean;
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  body: unknown;
}

export class ApiClient {
  constructor(readonly settings: Settings) {}

  private url(path: string, options: RequestOptions): string {
    const base = options.raw ? path : `${PLATFORM_API_PREFIX}${path}`;
    const url = new URL(`${this.settings.apiUrl}${base}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private async send(
    method: string,
    path: string,
    options: RequestOptions,
    token: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      [PLATFORM_CALLER_HEADER]: "cli",
    };
    if (options.body !== undefined)
      headers["content-type"] = "application/json";
    if (options.ifMatch) headers["if-match"] = options.ifMatch;
    if (options.ifNoneMatch) headers["if-none-match"] = options.ifNoneMatch;
    try {
      return await fetch(this.url(path, options), {
        method,
        headers,
        signal: options.signal,
        body:
          options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch (error) {
      throw new CliError(
        "NETWORK_ERROR",
        `${method} ${path}: ${messageOf(error)}`,
      );
    }
  }

  async request(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<ApiResponse> {
    const token = await getAccessToken(this.settings);
    let response = await this.send(method, path, options, token);
    if (response.status === 401) {
      const renewed = await getAccessToken(this.settings, { rejected: token });
      response = await this.send(method, path, options, renewed);
    }
    const text = await response.text();
    let body: unknown = null;
    if (text.trim() !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    if (!response.ok) throw toApiError(response.status, body);
    return { status: response.status, headers: response.headers, body };
  }

  async json<S extends z.ZodType>(
    schema: S,
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<{ data: z.output<S>; response: ApiResponse }> {
    const response = await this.request(method, path, options);
    const parsed = schema.safeParse(response.body);
    if (!parsed.success) {
      throw new CliError(
        "INVALID_RESPONSE",
        `${method} ${path} returned an unexpected body: ${parsed.error.message}`,
      );
    }
    return { data: parsed.data, response };
  }
}

function toApiError(status: number, body: unknown): ApiError {
  const parsed = platformErrorResponseSchema.safeParse(body);
  if (parsed.success) {
    const { code, message, details } = parsed.data.error;
    const extra = details?.map((d) => `  ${d.code}: ${d.message}`).join("\n");
    return new ApiError(code, extra ? `${message}\n${extra}` : message, status);
  }
  const text = typeof body === "string" && body ? body.slice(0, 200) : "";
  return new ApiError(`HTTP_${status}`, text || `HTTP ${status}`, status);
}

export function encodePath(path: string): string {
  return path
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}
