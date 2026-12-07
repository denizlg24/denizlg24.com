import { AppSettings, type ILeanAppSettings } from "@/models/AppSettings";
import { connectDB } from "./mongodb";

/**
 * Unattended-job model defaults. Policy, not catalog: overridable from the
 * AppSettings singleton and always fully qualified Gateway ids.
 *
 * These were environment variables until they became settings, so the shape
 * mirrors lib/timezone.ts: a cached async read of the singleton with a
 * hardcoded fallback, and a setter that busts the cache.
 */
export const DEFAULT_SEMANTIC_MODEL = "deepseek/deepseek-v3.2";
export const DEFAULT_UNATTENDED_MODEL = "anthropic/claude-haiku-4.5";

/** Composes Jarvis views: needs tool use and structured output, and speed. */
export const DEFAULT_JARVIS_VIEW_MODEL = "google/gemini-3.8-flash";

/**
 * Speaks for Jarvis on the self-hosted voice engine: time to first token above
 * all. Measured on the Gateway from Forge, 2026-12-07: gemini-3.5-flash-lite
 * 0.5–0.7 s, claude-haiku-5.5 ~1.3 s, gemini-3.8-flash ~3 s (it thinks first).
 */
export const DEFAULT_JARVIS_VOICE_MODEL = "google/gemini-3.5-flash-lite";

export type ModelSettingKey =
  | "semanticModel"
  | "unattendedModel"
  | "jarvisViewModel"
  | "jarvisVoiceModel";

const DEFAULTS: Record<ModelSettingKey, string> = {
  semanticModel: DEFAULT_SEMANTIC_MODEL,
  unattendedModel: DEFAULT_UNATTENDED_MODEL,
  jarvisViewModel: DEFAULT_JARVIS_VIEW_MODEL,
  jarvisVoiceModel: DEFAULT_JARVIS_VOICE_MODEL,
};

const CACHE_TTL_MS = 60_000;
let cached: {
  values: Record<ModelSettingKey, string>;
  fetchedAt: number;
} | null = null;

async function loadModelSettings(): Promise<Record<ModelSettingKey, string>> {
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.values;
  }
  try {
    await connectDB();
    const settings = await AppSettings.findById("singleton")
      .lean<ILeanAppSettings>()
      .exec();
    // An unset job follows the active subscription; on Gateway, the default.
    const { activeSubscriptionModel } = await import(
      "@/lib/ai-subscriptions/service"
    );
    const active = await activeSubscriptionModel().catch(() => null);
    const values: Record<ModelSettingKey, string> = {
      semanticModel:
        settings?.semanticModel?.trim() || active || DEFAULT_SEMANTIC_MODEL,
      unattendedModel:
        settings?.unattendedModel?.trim() || active || DEFAULT_UNATTENDED_MODEL,
      // Never follows a subscription: the composer needs the Gateway tool loop.
      jarvisViewModel:
        settings?.jarvisViewModel?.trim() || DEFAULT_JARVIS_VIEW_MODEL,
      // Gateway only, like the composer: the voice turn streams declared-only tools.
      jarvisVoiceModel:
        settings?.jarvisVoiceModel?.trim() || DEFAULT_JARVIS_VOICE_MODEL,
    };
    cached = { values, fetchedAt: Date.now() };
    return values;
  } catch {
    return cached?.values ?? DEFAULTS;
  }
}

export function invalidateModelSettings() {
  cached = null;
}

/** Model for semantic/JSON classification work. */
export async function getSemanticModel(): Promise<string> {
  return (await loadModelSettings()).semanticModel;
}

/** Default model for unattended text jobs (note categorization, drafts). */
export async function getUnattendedModel(): Promise<string> {
  return (await loadModelSettings()).unattendedModel;
}

/** Model for composing Jarvis views (tool loop + structured output). */
export async function getJarvisViewModel(): Promise<string> {
  return (await loadModelSettings()).jarvisViewModel;
}

/** Model for Jarvis's spoken turns on the self-hosted voice engine. */
export async function getJarvisVoiceModel(): Promise<string> {
  return (await loadModelSettings()).jarvisVoiceModel;
}

export async function getModelSettings(): Promise<{
  semanticModel: string | null;
  unattendedModel: string | null;
  jarvisViewModel: string | null;
  jarvisVoiceModel: string | null;
  effectiveSemanticModel: string;
  effectiveUnattendedModel: string;
  effectiveJarvisViewModel: string;
  effectiveJarvisVoiceModel: string;
}> {
  await connectDB();
  const settings = await AppSettings.findById("singleton")
    .lean<ILeanAppSettings>()
    .exec();
  const effective = await loadModelSettings();
  return {
    semanticModel: settings?.semanticModel ?? null,
    unattendedModel: settings?.unattendedModel ?? null,
    jarvisViewModel: settings?.jarvisViewModel ?? null,
    jarvisVoiceModel: settings?.jarvisVoiceModel ?? null,
    effectiveSemanticModel: effective.semanticModel,
    effectiveUnattendedModel: effective.unattendedModel,
    effectiveJarvisViewModel: effective.jarvisViewModel,
    effectiveJarvisVoiceModel: effective.jarvisVoiceModel,
  };
}

export async function setModelSetting(
  key: ModelSettingKey,
  model: string | null,
): Promise<string> {
  await connectDB();
  await AppSettings.findByIdAndUpdate(
    "singleton",
    { [key]: model },
    { upsert: true },
  ).exec();
  cached = null;
  return (await loadModelSettings())[key];
}
