import { voiceTurnRequestSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { verifyVoiceTurnToken } from "@/lib/jarvis/voice-token";
import { voiceTurnStream } from "@/lib/jarvis/voice-turn";
import { LlmConfigurationError, LlmModelError } from "@/lib/llm-errors";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * One LLM turn for a Jarvis session on the self-hosted speech service. Not an
 * admin route: the caller is the speech service, holding the per-session
 * token web minted when it opened the session.
 */
export async function POST(request: NextRequest) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  const conversationId = bearer ? verifyVoiceTurnToken(bearer) : null;
  if (!conversationId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = voiceTurnRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid voice turn" },
      { status: 400 },
    );
  }
  try {
    const stream = await voiceTurnStream(
      conversationId,
      parsed.data,
      request.signal,
    );
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson",
        "cache-control": "no-store",
        "x-accel-buffering": "no",
      },
    });
  } catch (error) {
    if (
      error instanceof LlmModelError ||
      error instanceof LlmConfigurationError
    ) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    throw error;
  }
}
