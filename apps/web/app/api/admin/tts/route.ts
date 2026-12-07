import { createGateway } from "@ai-sdk/gateway";
import { isLocalSpeechModel } from "@repo/schemas";
import { generateSpeech } from "ai";
import { type NextRequest, NextResponse } from "next/server";
import { getGatewayCredential } from "@/lib/ai-connections/gateway";
import { synthesizeLocalSpeech } from "@/lib/llm-service";
import { requireAdmin } from "@/lib/require-admin";
import { getTtsSettings } from "@/lib/tts-settings";

export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const authError = await requireAdmin(request);
  if (authError) return authError;
  let text: unknown;
  try {
    text = (await request.json()).text;
  } catch {
    return NextResponse.json(
      { error: "Invalid speech request" },
      { status: 400 },
    );
  }
  if (typeof text !== "string" || !text.trim() || text.length > 2_000) {
    return NextResponse.json(
      { error: "Speech text must be 1–2,000 characters" },
      { status: 400 },
    );
  }
  try {
    const settings = await getTtsSettings();
    if (isLocalSpeechModel(settings.effectiveTtsModel)) {
      const speech = await synthesizeLocalSpeech({
        model: settings.effectiveTtsModel,
        text: text.trim(),
        voice: settings.effectiveTtsVoice,
        format: "mp3",
        signal: request.signal,
      });
      return new Response(new Uint8Array(speech.audio), {
        headers: {
          "Content-Type": speech.contentType,
          "Cache-Control": "private, no-store",
        },
      });
    }
    const credential = await getGatewayCredential();
    const google = settings.effectiveTtsModel.startsWith("google/");
    const result = await generateSpeech({
      model: createGateway(credential).speechModel(settings.effectiveTtsModel),
      text: text.trim(),
      voice: settings.effectiveTtsVoice,
      ...(google && settings.ttsInstructions?.trim()
        ? { instructions: settings.ttsInstructions.trim() }
        : {}),
      outputFormat: google ? "wav" : "mp3",
      abortSignal: request.signal,
    });
    return new Response(new Uint8Array(result.audio.uint8Array), {
      headers: {
        "Content-Type": google ? "audio/wav" : "audio/mpeg",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    console.error("Speech generation failed", error);
    return NextResponse.json(
      { error: "Speech generation failed" },
      { status: 502 },
    );
  }
}
