import { jarvisUsageSchema } from "@repo/schemas";
import { type NextRequest, NextResponse } from "next/server";
import { logRealtimeUsage, realtimeBilling } from "@/lib/llm-service";
import { requireAdmin } from "@/lib/require-admin";

/** One realtime response's usage; the phone is the only party that sees `response.done`. */
export async function POST(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  const parsed = jarvisUsageSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid usage" },
      { status: 400 },
    );
  }
  const { usage, model } = parsed.data;
  const input = usage.input_token_details ?? {};
  const output = usage.output_token_details ?? {};
  const audioIn = input.audio_tokens ?? 0;
  const audioOut = output.audio_tokens ?? 0;
  const costUsd = await logRealtimeUsage({
    model,
    source: "jarvis",
    billing: await realtimeBilling(),
    usage: {
      audioInputTokens: audioIn,
      textInputTokens:
        input.text_tokens ?? Math.max(0, usage.input_tokens - audioIn),
      cachedInputTokens: input.cached_tokens ?? 0,
      audioOutputTokens: audioOut,
      textOutputTokens:
        output.text_tokens ?? Math.max(0, usage.output_tokens - audioOut),
    },
  });
  return NextResponse.json({ costUsd });
}
