import { type JarvisToolResult, jarvisToolCallSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { executeJarvisTool } from "@/lib/jarvis/tools";
import { requireAdmin } from "@/lib/require-admin";

/** `delegate_to_agent` with `wait` holds the call for up to ~100 s. */
export const maxDuration = 300;

/** Runs one server tool call from a realtime session; failures come back as text for the model. */
export async function POST(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const parsed = jarvisToolCallSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid tool call" },
      { status: 400 },
    );
  }
  const result: JarvisToolResult = await executeJarvisTool({
    conversationId: parsed.data.conversationId,
    callId: parsed.data.callId,
    name: parsed.data.name,
    rawArguments: parsed.data.arguments,
    signal: request.signal,
  });
  return NextResponse.json(result);
}
