import {
  DEFAULT_TTS_MODEL,
  defaultVoiceForModel,
  PROVIDER_TTS_MODEL,
  TTS_MODELS,
  voicesForModel,
} from "@repo/tts";
import { localSpeechAvailable } from "@/lib/llm-service";
import { AppSettings, type ILeanAppSettings } from "@/models/AppSettings";
import { connectDB } from "./mongodb";

/** Kokoro once the speech service is switched on, Gemini until then. */
export function defaultTtsModel(): string {
  return localSpeechAvailable() ? DEFAULT_TTS_MODEL : PROVIDER_TTS_MODEL;
}

export async function getTtsSettings() {
  await connectDB();
  const stored = await AppSettings.findById("singleton")
    .lean<ILeanAppSettings>()
    .exec();
  const model =
    stored?.ttsModel && TTS_MODELS.some((id) => id === stored.ttsModel)
      ? stored.ttsModel
      : defaultTtsModel();
  const voice =
    stored?.ttsVoice && voicesForModel(model).includes(stored.ttsVoice)
      ? stored.ttsVoice
      : defaultVoiceForModel(model);
  return {
    ttsModel: stored?.ttsModel ?? null,
    effectiveTtsModel: model,
    ttsVoice: stored?.ttsVoice ?? null,
    effectiveTtsVoice: voice,
    ttsInstructions: stored?.ttsInstructions ?? null,
  };
}

export async function setTtsSettings(update: {
  ttsModel?: string | null;
  ttsVoice?: string | null;
  ttsInstructions?: string | null;
}) {
  await connectDB();
  await AppSettings.findByIdAndUpdate("singleton", update, {
    upsert: true,
  }).exec();
}
