import { jarvisSessionRequestSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { startJarvisSession } from "@/lib/jarvis/session";
import { LlmConfigurationError, LlmTransportError } from "@/lib/llm-errors";
import { requireAdmin } from "@/lib/require-admin";

/** A realtime voice session for the phone: an ephemeral key plus the conversation it records into. */
export async function POST(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const parsed = jarvisSessionRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid session request" },
      { status: 400 },
    );
  }
  try {
    return NextResponse.json(await startJarvisSession(parsed.data));
  } catch (error) {
    if (
      error instanceof LlmConfigurationError ||
      error instanceof LlmTransportError
    ) {
      return NextResponse.json(
        { error: error.message },
        { status: error.status },
      );
    }
    throw error;
  }
}
