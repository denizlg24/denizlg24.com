import { jarvisTranscriptSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { saveJarvisTranscript } from "@/lib/jarvis/session";
import { requireAdmin } from "@/lib/require-admin";

type Context = { params: Promise<{ conversationId: string }> };

/** The whole transcript so far; the conversation then reads like any chat thread. */
export async function PUT(request: NextRequest, context: Context) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const { conversationId } = await context.params;
  const parsed = jarvisTranscriptSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid transcript" },
      { status: 400 },
    );
  }
  const saved = await saveJarvisTranscript(conversationId, parsed.data);
  if (!saved) {
    return NextResponse.json(
      { error: "Conversation not found" },
      { status: 404 },
    );
  }
  return NextResponse.json({ ok: true });
}
