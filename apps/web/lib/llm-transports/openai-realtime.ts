import { z } from "zod";
import { LlmTransportError } from "@/lib/llm-errors";

/**
 * The third provider call outside the Vercel AI Gateway, after transcription
 * and Cohere embeddings. The Gateway does carry realtime
 * (`gateway.experimental_realtime`), but as of 2026-12 only behind the AI
 * SDK's own normalized event protocol, with no documented wire format for a
 * native client, no documented semantic VAD or function tools for
 * `openai/gpt-realtime-2`, and a 25-minute session cap. Jarvis's audio runs
 * in Swift against OpenAI's documented wire protocol, so the phone gets a
 * short-lived OpenAI key minted here; the long-lived credential (an API key,
 * or the connected ChatGPT plan's token — see `realtimeCredential` in
 * `llm-service`) never leaves the server.
 * Revisit when the Gateway documents those. App code still calls `llm-service`.
 */

const REALTIME_BASE = "https://api.openai.com/v1/realtime";

const clientSecretSchema = z.object({
  value: z.string().min(1),
  expires_at: z.number(),
});

export interface RealtimeClientSecret {
  value: string;
  expiresAt: Date;
  url: string;
}

export async function requestRealtimeClientSecret({
  bearer,
  session,
  ttlSeconds,
  signal,
}: {
  /** An API key, or a ChatGPT plan's access token (billed to the plan). */
  bearer: string;
  /** A GA `session` object (`type: "realtime"`); `model` is required. */
  session: Record<string, unknown> & { model: string };
  ttlSeconds: number;
  signal?: AbortSignal;
}): Promise<RealtimeClientSecret> {
  const response = await fetch(`${REALTIME_BASE}/client_secrets`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      expires_after: { anchor: "created_at", seconds: ttlSeconds },
      session,
    }),
    signal: signal ?? AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new LlmTransportError(
      `OpenAI realtime ${response.status}: ${text.slice(0, 500)}`,
    );
  }
  const parsed = clientSecretSchema.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new LlmTransportError("OpenAI realtime returned no client secret");
  }
  return {
    value: parsed.data.value,
    expiresAt: new Date(parsed.data.expires_at * 1000),
    url: `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(session.model)}`,
  };
}
