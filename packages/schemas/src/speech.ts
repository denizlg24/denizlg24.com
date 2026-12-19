import { z } from "zod";

/**
 * The self-hosted speech service (`apps/speech`, speech.denizlg24.com):
 * transcription, synthesis and the realtime voice socket Jarvis talks to.
 * Model ids carry the `deniz/` prefix wherever a model id is stored, so a
 * setting or env var picks this service the same way it picks a provider.
 */
export const LOCAL_SPEECH_PREFIX = "deniz/";
export const LOCAL_TRANSCRIPTION_MODEL = "deniz/parakeet-tdt-0.6b-v3";
export const LOCAL_TTS_MODEL = "deniz/kokoro";

export function isLocalSpeechModel(model: string): boolean {
  return model.startsWith(LOCAL_SPEECH_PREFIX);
}

export const speechTranscriptionResponseSchema = z.object({
  text: z.string(),
  model: z.string(),
  durationSeconds: z.number().nonnegative(),
});
export type SpeechTranscriptionResponse = z.infer<
  typeof speechTranscriptionResponseSchema
>;

export const speechFormatSchema = z.enum(["wav", "mp3", "pcm"]);
export type SpeechFormat = z.infer<typeof speechFormatSchema>;

export const speechSynthesisRequestSchema = z.object({
  text: z.string().min(1).max(5_000),
  voice: z.string().min(1).max(40),
  speed: z.number().min(0.5).max(2).optional(),
  format: speechFormatSchema.optional(),
});
export type SpeechSynthesisRequest = z.infer<
  typeof speechSynthesisRequestSchema
>;

export const realtimeFunctionToolSchema = z.object({
  type: z.literal("function"),
  name: z.string().min(1).max(128),
  description: z.string().max(20_000).optional(),
  parameters: z.record(z.string(), z.unknown()),
});
export type RealtimeFunctionToolWire = z.infer<
  typeof realtimeFunctionToolSchema
>;

/** web → speech: open a realtime session, answered with a single-use socket key. */
export const speechRealtimeSessionRequestSchema = z.object({
  session: z.object({
    instructions: z.string(),
    tools: z.array(realtimeFunctionToolSchema),
    voice: z.string(),
    speed: z.number().min(0.5).max(2).optional(),
    turnDetection: z.object({
      eagerness: z.enum(["low", "medium", "high", "auto"]),
      createResponse: z.boolean().optional(),
      interruptResponse: z.boolean().optional(),
    }),
  }),
  /** Where the session asks for each LLM turn, and the bearer it presents there. */
  llm: z.object({ url: z.url(), token: z.string().min(16) }),
  ttlSeconds: z.number().int().min(10).max(900).optional(),
});
export type SpeechRealtimeSessionRequest = z.infer<
  typeof speechRealtimeSessionRequestSchema
>;

export const speechRealtimeSessionResponseSchema = z.object({
  value: z.string().min(1),
  expiresAt: z.string(),
  url: z.string(),
});
export type SpeechRealtimeSessionResponse = z.infer<
  typeof speechRealtimeSessionResponseSchema
>;

/** The conversation as the speech service replays it to web for each turn. */
export const voiceTurnItemSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("message"),
    role: z.enum(["user", "assistant"]),
    text: z.string().max(100_000),
    /** `data:` URLs the phone attached (`look`). */
    images: z.array(z.string().max(15_000_000)).max(8).optional(),
  }),
  z.object({
    type: z.literal("function_call"),
    callId: z.string().min(1).max(200),
    name: z.string().min(1).max(128),
    arguments: z.string().max(200_000),
  }),
  z.object({
    type: z.literal("function_call_output"),
    callId: z.string().min(1).max(200),
    output: z.string().max(500_000),
  }),
]);
export type VoiceTurnItem = z.infer<typeof voiceTurnItemSchema>;

/** speech → web, `POST /api/jarvis/voice/turn`. */
export const voiceTurnRequestSchema = z.object({
  instructions: z.string().max(200_000),
  tools: z.array(realtimeFunctionToolSchema).max(500),
  items: z.array(voiceTurnItemSchema).max(2_000),
});
export type VoiceTurnRequest = z.infer<typeof voiceTurnRequestSchema>;

/** One line of the NDJSON stream web answers a voice turn with. */
export type VoiceTurnEvent =
  | { type: "text"; text: string }
  | { type: "tool-call"; callId: string; name: string; arguments: string }
  | { type: "error"; message: string }
  | { type: "done" };
