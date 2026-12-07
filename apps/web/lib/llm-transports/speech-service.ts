import {
  type SpeechFormat,
  type SpeechRealtimeSessionRequest,
  type SpeechRealtimeSessionResponse,
  type SpeechTranscriptionResponse,
  speechRealtimeSessionResponseSchema,
  speechTranscriptionResponseSchema,
} from "@repo/schemas";
import {
  DEV_OAUTH_RESOURCES,
  OAUTH_RESOURCES,
  OAUTH_SUPERUSER_SCOPE,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { siteResourceConfig } from "@/lib/cloud-oauth";
import { LlmConfigurationError, LlmTransportError } from "@/lib/llm-errors";

/**
 * The self-hosted speech service (`apps/speech`). Every call carries a
 * `client_credentials` token for its resource, minted as this site's service
 * client — `WEB_SPEECH_OAUTH_CLIENT_*`, or the MCP connector's client when the
 * speech resource was bound to that one instead.
 */

const production = process.env.NODE_ENV === "production";
const EXPIRY_MARGIN_MS = 30_000;
const TOKEN_TIMEOUT_MS = 15_000;

interface SpeechConfig {
  /** Unset until the service is live: `SPEECH_URL` is the switch that moves speech onto it. */
  url: string | null;
  resource: string;
  issuer: string;
  credentials: { clientId: string; clientSecret: string } | null;
}

function speechConfig(): SpeechConfig {
  const resource =
    process.env.SPEECH_OAUTH_RESOURCE ??
    (production ? OAUTH_RESOURCES.speech : DEV_OAUTH_RESOURCES.speech);
  const clientId =
    process.env.WEB_SPEECH_OAUTH_CLIENT_ID ??
    process.env.WEB_MCP_OAUTH_CLIENT_ID;
  const clientSecret =
    process.env.WEB_SPEECH_OAUTH_CLIENT_SECRET ??
    process.env.WEB_MCP_OAUTH_CLIENT_SECRET;
  return {
    url: process.env.SPEECH_URL?.trim().replace(/\/$/, "") || null,
    resource,
    issuer: siteResourceConfig().issuer,
    credentials: clientId && clientSecret ? { clientId, clientSecret } : null,
  };
}

/** Whether speech runs on the self-hosted service; everything falls back to its provider when not. */
export function speechConfigured(): boolean {
  const config = speechConfig();
  return config.url !== null && config.credentials !== null;
}

const tokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number().optional(),
});

let cached: { token: string; expiresAt: number; key: string } | null = null;
let pending: Promise<string> | null = null;

async function requestToken(config: SpeechConfig): Promise<string> {
  if (!config.credentials) {
    throw new LlmConfigurationError(
      "WEB_SPEECH_OAUTH_CLIENT_ID/SECRET (or WEB_MCP_OAUTH_CLIENT_ID/SECRET) are not set; the speech service is unavailable",
    );
  }
  const { clientId, clientSecret } = config.credentials;
  const basic = btoa(
    `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
  );
  const response = await fetch(`${config.issuer}/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${basic}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      resource: config.resource,
      scope: OAUTH_SUPERUSER_SCOPE,
    }),
    signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new LlmTransportError(
      `Speech token request failed (HTTP ${response.status}) ${detail.slice(0, 200)}`.trim(),
      response.status >= 500 ? 502 : 500,
    );
  }
  const body = tokenResponseSchema.parse(await response.json());
  cached = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? 300) * 1000,
    key: `${config.issuer}|${config.resource}|${clientId}`,
  };
  return body.access_token;
}

async function speechToken(config: SpeechConfig): Promise<string> {
  const key = `${config.issuer}|${config.resource}|${config.credentials?.clientId ?? ""}`;
  if (
    cached &&
    cached.key === key &&
    cached.expiresAt - EXPIRY_MARGIN_MS > Date.now()
  ) {
    return cached.token;
  }
  if (pending) return pending;
  pending = requestToken(config).finally(() => {
    pending = null;
  });
  return pending;
}

async function speechFetch(
  path: string,
  init: RequestInit & { signal?: AbortSignal },
): Promise<Response> {
  const config = speechConfig();
  if (!config.url) {
    throw new LlmConfigurationError(
      "SPEECH_URL is not set; the self-hosted speech service is unavailable",
    );
  }
  const token = await speechToken(config);
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  let response: Response;
  try {
    response = await fetch(`${config.url}${path}`, { ...init, headers });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new LlmTransportError(
      `Speech service unreachable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new LlmTransportError(
      `Speech service answered HTTP ${response.status} ${detail.slice(0, 300)}`.trim(),
      response.status === 413 || response.status === 415
        ? response.status
        : 502,
    );
  }
  return response;
}

export async function transcribeWithSpeechService(
  file: File,
  signal?: AbortSignal,
): Promise<SpeechTranscriptionResponse> {
  const form = new FormData();
  form.set("file", file, file.name || "audio");
  const response = await speechFetch("/v1/transcriptions", {
    method: "POST",
    body: form,
    signal,
  });
  return speechTranscriptionResponseSchema.parse(await response.json());
}

export async function synthesizeWithSpeechService({
  text,
  voice,
  format = "mp3",
  speed,
  signal,
}: {
  text: string;
  voice: string;
  format?: SpeechFormat;
  speed?: number;
  signal?: AbortSignal;
}): Promise<{ audio: Uint8Array; contentType: string }> {
  const response = await speechFetch("/v1/speech", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, voice, format, ...(speed ? { speed } : {}) }),
    signal,
  });
  return {
    audio: new Uint8Array(await response.arrayBuffer()),
    contentType: response.headers.get("content-type") ?? "audio/mpeg",
  };
}

export async function openSpeechRealtimeSession(
  request: SpeechRealtimeSessionRequest,
): Promise<SpeechRealtimeSessionResponse> {
  const response = await speechFetch("/v1/realtime/client_secrets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(15_000),
  });
  return speechRealtimeSessionResponseSchema.parse(await response.json());
}
