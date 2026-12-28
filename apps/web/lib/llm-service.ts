import { createOpenAI } from "@ai-sdk/openai";
import type Anthropic from "@anthropic-ai/sdk";
import {
  isLocalSpeechModel,
  parseLocalModel,
  parseSubscriptionModel,
  type SpeechFormat,
  type SpeechRealtimeSessionRequest,
  type SpeechRealtimeSessionResponse,
} from "@repo/schemas";
import {
  type FlexibleSchema,
  generateText as generateTextOnce,
  isStepCount,
  jsonSchema,
  type LanguageModelUsage,
  type ModelMessage,
  Output,
  streamText as streamTextTurn,
  type ToolApprovalStatus,
  type ToolSet,
} from "ai";
import {
  chatgptAccessToken,
  claudeSubscriptionCredential,
  subscriptionSelection,
  subscriptionStatus,
} from "@/lib/ai-subscriptions/service";
import {
  CatalogUnavailableError,
  LlmConfigurationError,
  LlmModelError,
} from "@/lib/llm-errors";
import {
  findModel,
  type GatewayModel,
  listModels,
  type ModelFilter,
} from "@/lib/llm-model-catalog";
import { getSemanticModel } from "@/lib/llm-model-settings";
import {
  gatewayLanguageModel,
  isAnthropicModel,
  providerTools,
} from "@/lib/llm-transports/ai-gateway";
import { getGatewayAnthropicClient } from "@/lib/llm-transports/anthropic-gateway";
import { requestChatCompletion } from "@/lib/llm-transports/chat-completions";
import {
  chatgptSubscriptionModel,
  chatgptSubscriptionTools,
} from "@/lib/llm-transports/chatgpt-subscription";
import {
  type CohereEmbedInputType,
  type MultimodalEmbeddingInput,
  requestMultimodalEmbedding,
} from "@/lib/llm-transports/cohere-embeddings";
import { requestEmbedding } from "@/lib/llm-transports/embeddings";
import {
  type JevQuestions,
  type JevState,
  jevModelId,
  runJevEvaluation,
} from "@/lib/llm-transports/jev-evaluate";
import {
  LOCAL_MAX_OUTPUT_TOKENS,
  listLocalModels,
  localContextWindow,
  localLanguageModel,
} from "@/lib/llm-transports/local-gateway";
import {
  type RealtimeClientSecret,
  requestRealtimeClientSecret,
} from "@/lib/llm-transports/openai-realtime";
import { requestTranscription } from "@/lib/llm-transports/openai-transcription";
import {
  openSpeechRealtimeSession,
  speechConfigured,
  synthesizeWithSpeechService,
  transcribeWithSpeechService,
} from "@/lib/llm-transports/speech-service";
import {
  subscriptionText,
  subscriptionToolLoop,
  userContent,
} from "@/lib/llm-transports/subscription-oneshot";
import { connectDB } from "@/lib/mongodb";
import { LlmUsage } from "@/models/LlmUsage";

// The single application-facing LLM boundary. Every caller goes through the
// operations below; provider transports, model discovery, capability
// validation, usage logging, and cost estimation all live behind it.

export type LlmPurpose =
  | "chat"
  | "llm-api"
  | "enhance-note"
  | "triage-prefilter"
  | "triage-classify"
  | "triage-extract"
  | "triage-actions"
  | "note-categorize"
  | "semantic"
  | "topic-classify"
  | "hierarchy-draft"
  | "agent-memory-formation"
  | "agent-memory-consolidation"
  | "agent-memory-embedding"
  | "agent-memory-retrieval"
  | "agent-memory-query-summary"
  | "agent-task"
  | "agent-task-learning"
  | "transcription"
  | "triage-adjudicate"
  | "agent-memory-evaluation"
  | "incident-verdict"
  | "speech-narrate"
  | "nutrition-label"
  | "stream-recommend"
  | "stream-assistant"
  | "jarvis-view"
  | "jarvis-voice";

// Catalog capabilities each purpose requires before a request is sent.
// Per-request needs (tools/web search in chat) are added on top of these.
const PURPOSE_REQUIRED_TAGS: Record<LlmPurpose, string[]> = {
  chat: [],
  "llm-api": [],
  "enhance-note": [],
  "triage-prefilter": ["tool-use"],
  "triage-classify": ["tool-use"],
  "triage-extract": ["tool-use"],
  "triage-actions": ["tool-use"],
  "note-categorize": [],
  semantic: [],
  "topic-classify": [],
  "hierarchy-draft": [],
  "agent-memory-formation": ["tool-use"],
  "agent-memory-consolidation": ["tool-use"],
  "agent-memory-embedding": [],
  "agent-memory-retrieval": [],
  "agent-memory-query-summary": [],
  "agent-task": ["tool-use"],
  "agent-task-learning": ["tool-use"],
  // Never resolved against the catalog: speech models are not in it.
  transcription: [],
  // Nor are evaluation models. These purposes go to Jev through
  // `evaluateQuestions`, which never calls `resolveModel`.
  "triage-adjudicate": [],
  "agent-memory-evaluation": [],
  "incident-verdict": [],
  "speech-narrate": [],
  "nutrition-label": ["vision", "structured-output"],
  "stream-recommend": ["structured-output"],
  "stream-assistant": ["structured-output"],
  "jarvis-view": ["tool-use", "structured-output"],
  "jarvis-voice": ["tool-use"],
};

/**
 * Jev is not in the Gateway's model catalog — it lists language and
 * embedding models only — so its rate is a constant here, the same way the
 * transcription rates are. It is free while TypeSafe's launch promotion
 * lasts; a wrong rate shows up as wrong spend in usage reporting, never as a
 * failure, so this is the number to revisit rather than a thing to guard.
 */
const JEV_PRICING: Record<
  string,
  { inputTokens: number; outputTokens: number }
> = {
  "typesafe-ai/jev": { inputTokens: 0, outputTokens: 0 },
};

/**
 * An evaluation is a side pass over work the caller is already doing — triage
 * holds a worker, formation blocks the next candidate — and every caller
 * turns a failure into its documented fallback. So a stalled request has to
 * become that fallback rather than sit on a budget only checked between
 * candidates.
 */
const EVALUATION_TIMEOUT_MS = 15_000;

// Compatibility only: resolves model ids stored before the Gateway migration
// (Mongo triage settings, persisted conversations, desktop clients). This is
// not a selectable-model list — the catalog is.
const LEGACY_MODEL_ALIASES: Record<string, string> = {
  "claude-opus-4-7": "anthropic/claude-opus-4.7",
  "claude-opus-4-6": "anthropic/claude-opus-4.6",
  "claude-sonnet-4-6": "anthropic/claude-sonnet-4.6",
  "claude-opus-4-5": "anthropic/claude-opus-4.5",
  "claude-opus-4-5-20251101": "anthropic/claude-opus-4.5",
  "claude-sonnet-4-5": "anthropic/claude-sonnet-4.5",
  "claude-sonnet-4-5-20250929": "anthropic/claude-sonnet-4.5",
  "claude-haiku-4-5": "anthropic/claude-haiku-4.5",
  "claude-haiku-4-5-20251001": "anthropic/claude-haiku-4.5",
  "claude-opus-4-1-20250805": "anthropic/claude-opus-4.1",
  "claude-sonnet-4-0": "anthropic/claude-sonnet-4",
  "claude-sonnet-4-20250514": "anthropic/claude-sonnet-4",
  "claude-4-sonnet-20250514": "anthropic/claude-sonnet-4",
  "claude-opus-4-0": "anthropic/claude-opus-4",
  "claude-opus-4-20250514": "anthropic/claude-opus-4",
  "claude-4-opus-20250514": "anthropic/claude-opus-4",
  "claude-3-5-haiku-latest": "anthropic/claude-3.5-haiku",
  "claude-3-5-haiku-20241022": "anthropic/claude-3.5-haiku",
  "claude-3-haiku-20240307": "anthropic/claude-3-haiku",
  "deepseek-chat": "deepseek/deepseek-v3.2",
};

// Models known to accept `thinking: {type: "adaptive"}` on the Messages API.
// This is request-option policy, not a selectable list: catalog tags do not
// distinguish adaptive thinking from legacy budget-based thinking.
const ADAPTIVE_THINKING_MODELS = new Set([
  "anthropic/claude-opus-4.6",
  "anthropic/claude-opus-4.7",
  "anthropic/claude-opus-4.8",
  "anthropic/claude-sonnet-4.6",
  "anthropic/claude-sonnet-5",
  "anthropic/claude-fable-5",
]);

const DEFAULT_CONTEXT_WINDOW = 200_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

export {
  DEFAULT_SEMANTIC_MODEL,
  DEFAULT_UNATTENDED_MODEL,
  getUnattendedModel,
} from "./llm-model-settings";
export { getSemanticModel };

export function resolveLegacyAlias(model: string): string {
  return LEGACY_MODEL_ALIASES[model] ?? model;
}

export interface ResolvedModel {
  id: string;
  /** Null when the catalog was cold and the id passed through unvalidated. */
  catalogModel: GatewayModel | null;
}

export interface ResolveModelRequest {
  model: string;
  purpose: LlmPurpose;
  /** Extra capabilities required by this specific request. */
  requiredTags?: string[];
}

/**
 * Maps legacy aliases to Gateway ids and validates the model against the
 * live catalog (type + capability tags). On a cold catalog a fully qualified
 * id passes through so configured defaults keep working; anything else fails.
 */
export async function resolveModel({
  model,
  purpose,
  requiredTags = [],
}: ResolveModelRequest): Promise<ResolvedModel> {
  const id = resolveLegacyAlias(model);
  if (!id.includes("/")) {
    throw new LlmModelError(
      `Unknown model "${model}" — expected a fully qualified Gateway id such as "anthropic/claude-haiku-4.5"`,
    );
  }

  const allRequiredTags = [
    ...new Set([...PURPOSE_REQUIRED_TAGS[purpose], ...requiredTags]),
  ];

  let catalogModel: GatewayModel | null;
  try {
    catalogModel = await findModel(id);
  } catch (error) {
    if (error instanceof CatalogUnavailableError) {
      console.warn(
        `[llm-service] Catalog unavailable; proceeding with configured model "${id}" without capability validation`,
      );
      return { id, catalogModel: null };
    }
    throw error;
  }

  if (!catalogModel) {
    throw new LlmModelError(`Model "${id}" is not in the Gateway catalog`);
  }
  if (catalogModel.type !== "language") {
    throw new LlmModelError(`Model "${id}" is not a language model`);
  }
  for (const tag of allRequiredTags) {
    if (!catalogModel.tags.includes(tag)) {
      throw new LlmModelError(`Model "${id}" does not support "${tag}"`);
    }
  }

  return { id, catalogModel };
}

export async function resolveEmbeddingModel(
  model: string,
): Promise<ResolvedModel> {
  if (!model.includes("/")) {
    throw new LlmModelError(
      `Unknown embedding model "${model}" - expected a fully qualified Gateway id`,
    );
  }
  let catalogModel: GatewayModel | null;
  try {
    catalogModel = await findModel(model);
  } catch (error) {
    if (error instanceof CatalogUnavailableError) {
      console.warn(
        `[llm-service] Catalog unavailable; proceeding with configured embedding model "${model}"`,
      );
      return { id: model, catalogModel: null };
    }
    throw error;
  }
  if (!catalogModel) {
    throw new LlmModelError(
      `Embedding model "${model}" is not in the Gateway catalog`,
    );
  }
  if (!new Set(["embedding", "embed"]).has(catalogModel.type)) {
    throw new LlmModelError(`Model "${model}" is not an embedding model`);
  }
  return { id: model, catalogModel };
}

export interface CacheUsage {
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

/**
 * Local cost estimate from live catalog pricing (USD per token, including
 * cache read/write rates). Gateway billed spend stays authoritative. An
 * unknown model is never priced from a generic default — it logs $0 loudly.
 */
export function estimateCost({
  catalogModel,
  inputTokens,
  outputTokens,
  cacheUsage,
}: {
  catalogModel: GatewayModel | null;
  inputTokens: number;
  outputTokens: number;
  cacheUsage?: CacheUsage;
}): number {
  const pricing = catalogModel?.pricing;
  if (
    !pricing ||
    pricing.input === undefined ||
    (outputTokens > 0 && pricing.output === undefined)
  ) {
    console.warn(
      `[llm-service] No catalog pricing for "${catalogModel?.id ?? "unknown model"}"; recording cost as 0`,
    );
    return 0;
  }

  let cost = inputTokens * pricing.input + outputTokens * (pricing.output ?? 0);
  if (cacheUsage) {
    // Cache write/read rates come from the catalog; fall back to the
    // provider-typical multiples of the base input price.
    const cacheWrite = pricing.cacheWrite ?? pricing.input * 1.25;
    const cacheRead = pricing.cacheRead ?? pricing.input * 0.1;
    cost +=
      cacheUsage.cacheCreationInputTokens * cacheWrite +
      cacheUsage.cacheReadInputTokens * cacheRead;
  }
  return cost;
}

export async function logLlmUsage(params: {
  llmModel: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  systemPrompt: string;
  userPrompt: string;
  source: string;
}): Promise<void> {
  try {
    await connectDB();
    await LlmUsage.create(params);
  } catch (error) {
    console.error("Failed to log LLM usage:", error);
  }
}

export interface LlmRequestContext {
  purpose: LlmPurpose;
  /** Existing usage attribution label. */
  source: string;
  /** Existing conversation identifier, when one is already available. */
  conversationId?: string;
}

function getModelLimits(catalogModel: GatewayModel | null): {
  contextWindow: number;
  maxOutput: number;
} {
  return {
    contextWindow: catalogModel?.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
    maxOutput: catalogModel?.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
  };
}

export interface LlmUsageResult {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface EmbedTextRequest extends LlmRequestContext {
  model: string;
  dimensions: number;
  value: string;
}

export interface EmbedTextResult {
  model: string;
  dimensions: number;
  vector: number[];
  usage: LlmUsageResult;
}

export interface EmbedMultimodalRequest extends LlmRequestContext {
  model: string;
  dimensions: number;
  /** Each entry becomes one vector; text and image together embed as one item. */
  inputs: MultimodalEmbeddingInput[];
  inputType: CohereEmbedInputType;
}

export interface EmbedMultimodalResult {
  model: string;
  dimensions: number;
  vectors: number[][];
  usage: LlmUsageResult;
}

/**
 * Cohere is not in the Gateway catalog, so pricing cannot be resolved live the
 * way `estimateCost` does for Gateway models. These rates are USD per token and
 * must be updated by hand when Cohere changes them — a stale rate here shows up
 * as wrong spend in LLM usage reporting, not as a failure.
 */
const COHERE_EMBED_PRICING: Record<
  string,
  { inputTokens: number; imageTokens: number }
> = {
  "cohere/embed-v4.0": {
    inputTokens: 0.12 / 1_000_000,
    imageTokens: 0.47 / 1_000_000,
  },
};

export async function embedText({
  source,
  model,
  dimensions,
  value,
}: EmbedTextRequest): Promise<EmbedTextResult> {
  if (!value.trim()) throw new LlmModelError("Embedding input cannot be empty");
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4_096) {
    throw new LlmModelError("Embedding dimensions must be between 1 and 4096");
  }
  const resolved = await resolveEmbeddingModel(model);
  const result = await requestEmbedding({
    model: resolved.id,
    input: value,
    dimensions,
  });
  const usage = {
    inputTokens: result.inputTokens,
    outputTokens: 0,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens: result.inputTokens,
      outputTokens: 0,
    }),
  };
  await logLlmUsage({
    llmModel: resolved.id,
    inputTokens: usage.inputTokens,
    outputTokens: 0,
    costUsd: usage.costUsd,
    systemPrompt: "Generate a semantic embedding.",
    userPrompt: "[agent-memory embedding input redacted]",
    source,
  });
  return {
    model: resolved.id,
    dimensions,
    vector: result.vector,
    usage,
  };
}

/**
 * Embeds text, images, or both into one shared vector space, so a text query
 * can retrieve an image and vice versa. Unlike every other operation here this
 * bypasses the Gateway, which cannot express a multimodal embedding request.
 */
export async function embedMultimodal({
  source,
  model,
  dimensions,
  inputs,
  inputType,
}: EmbedMultimodalRequest): Promise<EmbedMultimodalResult> {
  if (inputs.length === 0) {
    throw new LlmModelError("Multimodal embedding requires at least one input");
  }
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4_096) {
    throw new LlmModelError("Embedding dimensions must be between 1 and 4096");
  }

  const result = await requestMultimodalEmbedding({
    model,
    inputs,
    dimensions,
    inputType,
  });

  const pricing = COHERE_EMBED_PRICING[model];
  if (!pricing) {
    console.warn(
      `[llm-service] No local pricing for multimodal model "${model}"; recording cost as 0`,
    );
  }
  const costUsd = pricing
    ? result.inputTokens * pricing.inputTokens +
      result.imageTokens * pricing.imageTokens
    : 0;

  const usage = {
    // Image tokens are billed on a separate meter; fold them in so usage
    // reporting reflects everything that was actually charged.
    inputTokens: result.inputTokens + result.imageTokens,
    outputTokens: 0,
    costUsd,
  };
  await logLlmUsage({
    llmModel: model,
    inputTokens: usage.inputTokens,
    outputTokens: 0,
    costUsd,
    systemPrompt: "Generate a multimodal semantic embedding.",
    userPrompt: "[agent-memory multimodal embedding input redacted]",
    source,
  });

  return { model, dimensions, vectors: result.vectors, usage };
}

/**
 * Speech models are absent from the Gateway catalog, so — exactly as with
 * Cohere above — pricing cannot be resolved live and these rates are USD and
 * hand-maintained. OpenAI bills transcription two different ways: newer models
 * per token (audio and text metered separately), `whisper-1` per minute. A
 * model missing from this table still transcribes; it logs $0 and warns.
 */
const OPENAI_TRANSCRIPTION_PRICING: Record<
  string,
  {
    audioInputTokens?: number;
    textInputTokens?: number;
    textOutputTokens?: number;
    perMinute?: number;
  }
> = {
  "gpt-4o-transcribe": {
    audioInputTokens: 6.0 / 1_000_000,
    textInputTokens: 2.5 / 1_000_000,
    textOutputTokens: 10.0 / 1_000_000,
  },
  "gpt-4o-mini-transcribe": {
    audioInputTokens: 3.0 / 1_000_000,
    textInputTokens: 1.25 / 1_000_000,
    textOutputTokens: 5.0 / 1_000_000,
  },
  "gpt-transcribe": { perMinute: 0.0045 },
  "whisper-1": { perMinute: 0.006 },
};

export interface TranscribeAudioRequest extends LlmRequestContext {
  model: string;
  file: File;
  /** Preceding transcript, so a piece cut mid-sentence continues it. */
  prompt?: string;
  signal?: AbortSignal;
}

export interface TranscribeAudioResult {
  text: string;
  model: string;
  language?: string;
  /** Audio length, only when the model reports duration rather than tokens. */
  durationSeconds?: number;
  usage: LlmUsageResult;
}

export async function transcribeAudio({
  source,
  model,
  file,
  prompt,
  signal,
}: TranscribeAudioRequest): Promise<TranscribeAudioResult> {
  if (isLocalSpeechModel(model)) {
    return transcribeLocally({ source, model, file, signal });
  }
  const result = await requestTranscription({ file, model, prompt, signal });

  const pricing = OPENAI_TRANSCRIPTION_PRICING[model];
  const { audioInputTokens, textInputTokens, textOutputTokens, seconds } =
    result.usage;

  // The rate table and the meter OpenAI actually billed on have to agree. A
  // model that switches meters — or a rate entered under the wrong one —
  // otherwise logs a silent $0 that reads as "free" rather than "unpriced".
  let costUsd = 0;
  if (seconds !== undefined) {
    if (pricing?.perMinute === undefined) {
      console.warn(
        `[llm-service] No per-minute rate for transcription model "${model}"; recording cost as 0`,
      );
    } else {
      costUsd = (seconds / 60) * pricing.perMinute;
    }
  } else if (
    pricing?.audioInputTokens === undefined &&
    pricing?.textInputTokens === undefined
  ) {
    console.warn(
      `[llm-service] No per-token rate for transcription model "${model}"; recording cost as 0`,
    );
  } else {
    costUsd =
      audioInputTokens * (pricing.audioInputTokens ?? 0) +
      textInputTokens * (pricing.textInputTokens ?? 0) +
      textOutputTokens * (pricing.textOutputTokens ?? 0);
  }

  const usage = {
    // A per-minute model reports no tokens at all; the cost is still exact, so
    // zeros here mean "not metered in tokens", not "nothing was billed".
    inputTokens: audioInputTokens + textInputTokens,
    outputTokens: textOutputTokens,
    costUsd,
  };
  await logLlmUsage({
    llmModel: model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd,
    systemPrompt: "Transcribe recorded audio.",
    userPrompt: `[audio ${file.name}, ${file.size} bytes]`,
    source,
  });

  return {
    text: result.text,
    model,
    language: result.language,
    durationSeconds: seconds,
    usage,
  };
}

/**
 * The self-hosted speech service: no tokens and no bill, so usage is logged
 * at $0 under the service's model id, for the record of what was transcribed.
 * A piece-wise `prompt` is not needed — the service cuts long audio at pauses.
 */
async function transcribeLocally({
  source,
  model,
  file,
  signal,
}: Pick<
  TranscribeAudioRequest,
  "source" | "model" | "file" | "signal"
>): Promise<TranscribeAudioResult> {
  const result = await transcribeWithSpeechService(file, signal);
  const usage = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  await logLlmUsage({
    llmModel: result.model,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    systemPrompt: "Transcribe recorded audio.",
    userPrompt: `[audio ${file.name}, ${file.size} bytes, ${Math.round(result.durationSeconds)}s]`,
    source,
  });
  return {
    text: result.text,
    model: model === result.model ? model : result.model,
    durationSeconds: result.durationSeconds,
    usage,
  };
}

export interface SynthesizeSpeechRequest {
  model: string;
  text: string;
  voice: string;
  format?: SpeechFormat;
  signal?: AbortSignal;
}

/** Synthesis on the self-hosted service; Gateway speech models stay with the AI SDK caller. */
export async function synthesizeLocalSpeech({
  model,
  text,
  voice,
  format,
  signal,
}: SynthesizeSpeechRequest): Promise<{
  audio: Uint8Array;
  contentType: string;
}> {
  if (!isLocalSpeechModel(model)) {
    throw new LlmModelError(`"${model}" is not a self-hosted speech model`);
  }
  return synthesizeWithSpeechService({ text, voice, format, signal });
}

/** Whether speech (Jarvis, transcription, synthesis) runs on the self-hosted service. */
export function localSpeechAvailable(): boolean {
  return speechConfigured();
}

/** A realtime session on the self-hosted service: a single-use socket key for the phone. */
export async function mintLocalVoiceSession(
  request: SpeechRealtimeSessionRequest,
): Promise<SpeechRealtimeSessionResponse> {
  return openSpeechRealtimeSession(request);
}

export interface VoiceTurnStreamRequest extends LlmRequestContext {
  model: string;
  instructions: string;
  messages: ModelMessage[];
  /** Declared only: the phone and web's tool route run them, never this turn. */
  tools: ToolSet;
  abortSignal?: AbortSignal;
  /** What he last said, for the usage log (which requires a prompt). */
  logPrompt: string;
}

/**
 * One spoken turn for the self-hosted voice engine: a single step that ends
 * at the first tool call, since tools run on the phone or through
 * `/jarvis/tools` and come back as the next turn. Built for time to first
 * token: Gateway only, reasoning at its floor, a short output cap.
 */
export async function streamVoiceTurn({
  purpose,
  source,
  model,
  instructions,
  messages,
  tools,
  abortSignal,
  logPrompt,
}: VoiceTurnStreamRequest) {
  if (parseSubscriptionModel(model)) {
    throw new LlmModelError(
      "The Jarvis voice model must be a Gateway model: a subscription transport cannot stream declared-only tools",
    );
  }
  const resolved = await resolveModel({
    model,
    purpose,
    requiredTags: modelMessagesContainImages(messages) ? ["vision"] : [],
  });
  const limits = getModelLimits(resolved.catalogModel);
  const reasoningModel =
    resolved.catalogModel?.tags.includes("reasoning") ?? false;
  return streamTextTurn<ToolSet>({
    model: await gatewayLanguageModel(resolved.id),
    instructions,
    messages,
    tools,
    maxOutputTokens: Math.min(1_024, limits.maxOutput),
    ...(reasoningModel && !ADAPTIVE_THINKING_MODELS.has(resolved.id)
      ? { reasoning: "minimal" as const }
      : {}),
    providerOptions: {
      anthropic: { cacheControl: { type: "ephemeral" } },
    },
    maxRetries: 1,
    abortSignal,
    onEnd: async ({ totalUsage }) => {
      const cacheRead = totalUsage.inputTokenDetails.cacheReadTokens ?? 0;
      const cacheWrite = totalUsage.inputTokenDetails.cacheWriteTokens ?? 0;
      const inputTokens = totalUsage.inputTokens ?? 0;
      const outputTokens = totalUsage.outputTokens ?? 0;
      await logLlmUsage({
        llmModel: resolved.id,
        inputTokens,
        outputTokens,
        costUsd: estimateCost({
          catalogModel: resolved.catalogModel,
          inputTokens:
            totalUsage.inputTokenDetails.noCacheTokens ??
            Math.max(0, inputTokens - cacheRead - cacheWrite),
          outputTokens,
          cacheUsage: {
            cacheCreationInputTokens: cacheWrite,
            cacheReadInputTokens: cacheRead,
          },
        }),
        systemPrompt: "Jarvis voice turn.",
        userPrompt: logPrompt,
        source,
      });
    },
  });
}

/**
 * Realtime speech-to-speech rates per token, USD, hand-maintained for the
 * the call goes straight to OpenAI (see `openai-realtime.ts` for why).
 * Audio and text are billed apart on both sides; cached input is one rate.
 */
const OPENAI_REALTIME_PRICING: Record<
  string,
  {
    audioInput: number;
    audioOutput: number;
    textInput: number;
    textOutput: number;
    cachedInput: number;
  }
> = {
  "gpt-realtime-2.1": {
    audioInput: 32 / 1_000_000,
    audioOutput: 64 / 1_000_000,
    textInput: 4 / 1_000_000,
    textOutput: 24 / 1_000_000,
    cachedInput: 0.4 / 1_000_000,
  },
  "gpt-realtime-2": {
    audioInput: 32 / 1_000_000,
    audioOutput: 64 / 1_000_000,
    textInput: 4 / 1_000_000,
    textOutput: 24 / 1_000_000,
    cachedInput: 0.4 / 1_000_000,
  },
  "gpt-realtime-2.1-mini": {
    audioInput: 10 / 1_000_000,
    audioOutput: 20 / 1_000_000,
    textInput: 0.6 / 1_000_000,
    textOutput: 2.4 / 1_000_000,
    cachedInput: 0.3 / 1_000_000,
  },
  "gpt-realtime": {
    audioInput: 32 / 1_000_000,
    audioOutput: 64 / 1_000_000,
    textInput: 4 / 1_000_000,
    textOutput: 16 / 1_000_000,
    cachedInput: 0.4 / 1_000_000,
  },
};

export type RealtimeBilling = "plan" | "api";

/**
 * Who pays for realtime: a connected ChatGPT plan when there is one (its
 * access token opens realtime sessions billed to the subscription, verified
 * 2026-12-05), else `OPENAI_API_KEY`. `JARVIS_REALTIME_BILLING=api` forces
 * the key.
 */
export async function realtimeBilling(): Promise<RealtimeBilling> {
  if (process.env.JARVIS_REALTIME_BILLING === "api") return "api";
  return (await subscriptionStatus()).chatgpt.configured ? "plan" : "api";
}

async function realtimeCredential(billing: RealtimeBilling): Promise<string> {
  if (billing === "plan") return chatgptAccessToken();
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    throw new LlmConfigurationError(
      "Neither a ChatGPT plan nor OPENAI_API_KEY is configured; realtime voice is unavailable",
    );
  }
  return apiKey;
}

/** A realtime session's short-lived key; the long-lived credential stays here. */
export async function mintRealtimeSession(request: {
  session: Record<string, unknown> & { model: string };
  ttlSeconds: number;
}): Promise<RealtimeClientSecret & { billing: RealtimeBilling }> {
  const billing = await realtimeBilling();
  const secret = await requestRealtimeClientSecret({
    ...request,
    bearer: await realtimeCredential(billing),
  });
  return { ...secret, billing };
}

export interface RealtimeUsage {
  audioInputTokens: number;
  textInputTokens: number;
  cachedInputTokens: number;
  audioOutputTokens: number;
  textOutputTokens: number;
}

/** One realtime response's usage, as the phone read it off `response.done`. */
export async function logRealtimeUsage({
  model,
  usage,
  source,
  billing,
}: {
  model: string;
  usage: RealtimeUsage;
  source: string;
  /** Plan usage is logged at $0, like the other subscription calls. */
  billing: RealtimeBilling;
}): Promise<number> {
  const pricing = OPENAI_REALTIME_PRICING[model];
  let costUsd = 0;
  if (billing === "plan") {
    // Covered by the subscription; nothing is billed per token.
  } else if (!pricing) {
    console.warn(
      `[llm-service] No realtime rate for "${model}"; recording cost as 0`,
    );
  } else {
    // Cached tokens are a subset of the input counts and billed instead of them.
    const cached = Math.min(
      usage.cachedInputTokens,
      usage.audioInputTokens + usage.textInputTokens,
    );
    const cachedAudio = Math.min(cached, usage.audioInputTokens);
    const cachedText = cached - cachedAudio;
    costUsd =
      (usage.audioInputTokens - cachedAudio) * pricing.audioInput +
      (usage.textInputTokens - cachedText) * pricing.textInput +
      cached * pricing.cachedInput +
      usage.audioOutputTokens * pricing.audioOutput +
      usage.textOutputTokens * pricing.textOutput;
  }
  await logLlmUsage({
    llmModel: billing === "plan" ? `chatgpt/${model}` : model,
    inputTokens: usage.audioInputTokens + usage.textInputTokens,
    outputTokens: usage.audioOutputTokens + usage.textOutputTokens,
    costUsd,
    systemPrompt: "Realtime voice session.",
    userPrompt: "[realtime audio]",
    source,
  });
  return costUsd;
}

export interface EvaluateQuestionsRequest<Q extends JevQuestions>
  extends LlmRequestContext {
  /** Everything the questions may refer to, as text or a JSON object. */
  state: JevState;
  questions: Q;
  /** One line for the usage log, since there is no prompt to record. */
  describe: string;
  signal?: AbortSignal;
}

export interface EvaluateQuestionsResult<Q extends JevQuestions> {
  answers: Awaited<ReturnType<typeof runJevEvaluation<Q>>>["answers"];
  model: string;
  usage: LlmUsageResult;
}

/**
 * Typed questions against one shared state, answered by a System One model.
 *
 * Use this wherever the code needs a value from a fixed set rather than
 * prose: the model cannot answer outside the options, and the distribution
 * it returns is calibrated, which is the difference between a gate that
 * means something and a language model's opinion of its own certainty.
 * Answers are read through `jevConfidence` and friends in `@repo/schemas`.
 */
export async function evaluateQuestions<Q extends JevQuestions>({
  state,
  questions,
  describe,
  signal,
  source,
}: EvaluateQuestionsRequest<Q>): Promise<EvaluateQuestionsResult<Q>> {
  const deadline = AbortSignal.timeout(EVALUATION_TIMEOUT_MS);
  const result = await runJevEvaluation({
    state,
    questions,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  const model = result.response.modelId || jevModelId();
  const inputTokens = result.usage.inputTokens ?? 0;
  const outputTokens = result.usage.outputTokens ?? 0;
  const pricing = JEV_PRICING[model];
  if (!pricing) {
    console.warn(
      `[llm-service] No rate for evaluation model "${model}"; recording cost as 0`,
    );
  }
  const costUsd =
    inputTokens * (pricing?.inputTokens ?? 0) +
    outputTokens * (pricing?.outputTokens ?? 0);
  const usage = { inputTokens, outputTokens, costUsd };
  await logLlmUsage({
    llmModel: model,
    inputTokens,
    outputTokens,
    costUsd,
    systemPrompt: describe,
    userPrompt: Object.keys(questions).join(", "),
    source,
  });
  return { answers: result.answers, model, usage };
}

export interface GenerateTextRequest extends LlmRequestContext {
  model: string;
  system: string;
  /** Redacted replacement for usage logs when the system prompt has private context. */
  logSystemPrompt?: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
}

export interface TextResult {
  text: string;
  usage: LlmUsageResult;
}

export async function generateText({
  purpose,
  source,
  model,
  system,
  logSystemPrompt,
  prompt,
  maxTokens,
  temperature,
}: GenerateTextRequest): Promise<TextResult> {
  const subscription = parseSubscriptionModel(model);
  if (subscription) {
    const result = await subscriptionText({
      target: subscription,
      system,
      content: [{ type: "text", text: prompt }],
    });
    logLlmUsage({
      llmModel: model,
      ...result.usage,
      costUsd: 0,
      systemPrompt: logSystemPrompt ?? system,
      userPrompt: prompt,
      source,
    });
    return { text: result.text, usage: { ...result.usage, costUsd: 0 } };
  }
  const resolved = await resolveModel({ model, purpose });
  const client = await getGatewayAnthropicClient();
  const limits = getModelLimits(resolved.catalogModel);

  const response = await client.messages.create({
    model: resolved.id as Anthropic.Model,
    max_tokens: Math.min(maxTokens ?? limits.maxOutput, limits.maxOutput),
    ...(temperature !== undefined ? { temperature } : {}),
    system,
    messages: [{ role: "user", content: prompt }],
  });

  const text = response.content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("");

  const usage = {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    }),
  };

  logLlmUsage({
    llmModel: resolved.id,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    systemPrompt: logSystemPrompt ?? system,
    userPrompt: prompt,
    source,
  });

  return { text, usage };
}

export interface GenerateToolResultRequest extends LlmRequestContext {
  model: string;
  system: string;
  prompt: string;
  /** Optional multimodal content; `prompt` remains the redacted/loggable text. */
  content?: Anthropic.MessageParam["content"];
  tool: Anthropic.Tool;
  maxTokens: number;
  temperature?: number;
  /** Redacted replacement for usage logs when the system prompt has private context. */
  logSystemPrompt?: string;
  /** Override for the logged prompt (e.g. truncated or redacted variants). */
  logUserPrompt?: string;
}

export interface ToolResultOutcome {
  /** The forced tool's input, or undefined when the model produced none. */
  input: Record<string, unknown> | undefined;
  usage: LlmUsageResult;
}

export async function generateToolResult({
  purpose,
  source,
  model,
  system,
  prompt,
  content,
  tool,
  maxTokens,
  temperature,
  logSystemPrompt,
  logUserPrompt,
}: GenerateToolResultRequest): Promise<ToolResultOutcome> {
  const subscription = parseSubscriptionModel(model);
  if (subscription) {
    const result = await subscriptionToolLoop({
      target: subscription,
      system,
      content: userContent(content, prompt),
      output: {
        name: tool.name,
        description: tool.description,
        schema: jsonSchema<Record<string, unknown>>(tool.input_schema),
      },
    });
    logLlmUsage({
      llmModel: model,
      ...result.usage,
      costUsd: 0,
      systemPrompt: logSystemPrompt ?? system,
      userPrompt: logUserPrompt ?? prompt,
      source,
    });
    return { input: result.input, usage: { ...result.usage, costUsd: 0 } };
  }
  const resolved = await resolveModel({
    model,
    purpose,
    requiredTags: ["tool-use"],
  });
  const client = await getGatewayAnthropicClient();
  const outputLimit = Math.min(
    maxTokens,
    getModelLimits(resolved.catalogModel).maxOutput,
  );

  const response = await client.messages.create({
    model: resolved.id as Anthropic.Model,
    max_tokens: outputLimit,
    ...(temperature !== undefined ? { temperature } : {}),
    system,
    tools: [tool],
    tool_choice: {
      type: "tool",
      name: tool.name,
      disable_parallel_tool_use: true,
    },
    messages: [{ role: "user", content: content ?? prompt }],
  });

  let input: Record<string, unknown> | undefined;
  for (const block of response.content) {
    if (
      block.type === "tool_use" &&
      block.name === tool.name &&
      typeof block.input === "object" &&
      block.input !== null
    ) {
      input = block.input as Record<string, unknown>;
      break;
    }
  }

  const usage = {
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens: response.usage.input_tokens,
      outputTokens: response.usage.output_tokens,
    }),
  };

  logLlmUsage({
    llmModel: resolved.id,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    systemPrompt: logSystemPrompt ?? system,
    userPrompt: logUserPrompt ?? prompt,
    source,
  });

  return { input, usage };
}

export interface ToolLoopServerTool {
  tool: Anthropic.Tool;
  /** Runs the model's tool call and returns the tool_result text. */
  handler: (input: Record<string, unknown>) => Promise<string> | string;
}

export interface RunToolLoopRequest extends LlmRequestContext {
  model: string;
  /**
   * Invariant system prefix, cached across calls. Request-varying context
   * belongs in `system`, which gets its own breakpoint: it is constant for the
   * duration of one loop, so every round after the first reads it from cache
   * even when it changed since the previous call.
   */
  cachedSystem?: string;
  system: string;
  prompt: string;
  /** Optional multimodal content; `prompt` remains the redacted/loggable text. */
  content?: Anthropic.MessageParam["content"];
  /** Read-only tools the model may call each round; executed server-side. */
  serverTools: ToolLoopServerTool[];
  /** Terminal tool: when the model calls it, its input is returned. */
  outputTool: Anthropic.Tool;
  maxTokens: number;
  temperature?: number;
  logSystemPrompt?: string;
  logUserPrompt?: string;
}

/**
 * Moves the incremental cache breakpoint onto the final content block, so each
 * round reads the previous rounds' tool results from cache instead of resending
 * them. Blocks are copied rather than mutated because the same array is reused
 * across rounds.
 */
function withMovedCacheBreakpoint(
  messages: Anthropic.MessageParam[],
): Anthropic.MessageParam[] {
  const marked = messages.map((message) =>
    typeof message.content === "string"
      ? message
      : {
          ...message,
          content: message.content.map((block) =>
            "cache_control" in block && block.cache_control
              ? { ...block, cache_control: null }
              : block,
          ) as Anthropic.MessageParam["content"],
        },
  );

  const last = marked.at(-1);
  if (!last || typeof last.content === "string" || last.content.length === 0) {
    return marked;
  }
  const blocks = [...last.content];
  const finalBlock = blocks.at(-1);
  if (!finalBlock) return marked;
  blocks[blocks.length - 1] = {
    ...finalBlock,
    cache_control: { type: "ephemeral" },
  } as (typeof blocks)[number];
  marked[marked.length - 1] = { ...last, content: blocks };
  return marked;
}

export interface ToolLoopOutcome {
  /** The terminal tool's input, or undefined when the model produced none. */
  input: Record<string, unknown> | undefined;
  usage: LlmUsageResult;
  /** Model turns actually taken, including the forced terminal round. */
  rounds: number;
}

function firstToolUse(
  content: Anthropic.ContentBlock[],
  accept: (name: string) => boolean,
): { id: string; name: string; input: Record<string, unknown> } | null {
  for (const block of content) {
    if (
      block.type === "tool_use" &&
      accept(block.name) &&
      typeof block.input === "object" &&
      block.input !== null
    ) {
      return {
        id: block.id,
        name: block.name,
        input: block.input as Record<string, unknown>,
      };
    }
  }
  return null;
}

/**
 * Single-shot forced-tool calls (`generateToolResult`) with a read loop in
 * front: the model may call the provided server tools to gather context for as
 * long as it keeps asking, each result is fed back, and the terminal tool is
 * forced once it stops so a structured result always comes back.
 */
export async function runToolLoop({
  purpose,
  source,
  model,
  cachedSystem,
  system,
  prompt,
  content,
  serverTools,
  outputTool,
  maxTokens,
  temperature,
  logSystemPrompt,
  logUserPrompt,
}: RunToolLoopRequest): Promise<ToolLoopOutcome> {
  const subscription = parseSubscriptionModel(model);
  if (subscription) {
    const combinedSystem = [cachedSystem, system].filter(Boolean).join("\n\n");
    const result = await subscriptionToolLoop({
      target: subscription,
      system: combinedSystem,
      content: userContent(content, prompt),
      serverTools: serverTools.map((entry) => ({
        name: entry.tool.name,
        description: entry.tool.description,
        inputSchema: entry.tool.input_schema,
        execute: entry.handler,
      })),
      output: {
        name: outputTool.name,
        description: outputTool.description,
        schema: jsonSchema<Record<string, unknown>>(outputTool.input_schema),
      },
    });
    logLlmUsage({
      llmModel: model,
      ...result.usage,
      costUsd: 0,
      systemPrompt: logSystemPrompt ?? combinedSystem,
      userPrompt: logUserPrompt ?? prompt,
      source,
    });
    return {
      input: result.input,
      usage: { ...result.usage, costUsd: 0 },
      rounds: result.rounds,
    };
  }
  const resolved = await resolveModel({
    model,
    purpose,
    requiredTags: ["tool-use"],
  });
  const client = await getGatewayAnthropicClient();
  const outputLimit = Math.min(
    maxTokens,
    getModelLimits(resolved.catalogModel).maxOutput,
  );
  const serverByName = new Map(
    serverTools.map((entry) => [entry.tool.name, entry]),
  );
  const allTools = [...serverTools.map((entry) => entry.tool), outputTool];
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: content ?? prompt },
  ];

  // Anthropic caches the prefix tools -> system -> messages, so the first
  // breakpoint also covers every tool definition. The second one ends the
  // per-call context, which is fixed for this loop and so is read back by
  // every subsequent round.
  const systemParam: Anthropic.MessageCreateParams["system"] = cachedSystem
    ? [
        {
          type: "text",
          text: cachedSystem,
          cache_control: { type: "ephemeral" },
        },
        ...(system
          ? [
              {
                type: "text" as const,
                text: system,
                cache_control: { type: "ephemeral" as const },
              },
            ]
          : []),
      ]
    : system;

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheCreationInputTokens = 0;
  let cacheReadInputTokens = 0;
  let toolInput: Record<string, unknown> | undefined;
  let rounds = 0;

  const call = async (force: boolean) => {
    const response = await client.messages.create({
      model: resolved.id as Anthropic.Model,
      max_tokens: outputLimit,
      ...(temperature !== undefined ? { temperature } : {}),
      system: systemParam,
      tools: force ? [outputTool] : allTools,
      tool_choice: force
        ? {
            type: "tool",
            name: outputTool.name,
            disable_parallel_tool_use: true,
          }
        : { type: "auto", disable_parallel_tool_use: true },
      messages: cachedSystem ? withMovedCacheBreakpoint(messages) : messages,
    });
    rounds += 1;
    inputTokens += response.usage.input_tokens;
    outputTokens += response.usage.output_tokens;
    cacheCreationInputTokens += response.usage.cache_creation_input_tokens ?? 0;
    cacheReadInputTokens += response.usage.cache_read_input_tokens ?? 0;
    return response;
  };

  while (!toolInput) {
    const response = await call(false);
    const output = firstToolUse(
      response.content,
      (name) => name === outputTool.name,
    );
    if (output) {
      toolInput = output.input;
      break;
    }
    const read = firstToolUse(response.content, (name) =>
      serverByName.has(name),
    );
    if (!read) break;
    messages.push({ role: "assistant", content: response.content });
    let result: string;
    try {
      result = (await serverByName.get(read.name)?.handler(read.input)) ?? "";
    } catch (error) {
      result = `Tool error: ${error instanceof Error ? error.message : String(error)}`;
    }
    messages.push({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: read.id, content: result }],
    });
  }

  if (!toolInput) {
    const response = await call(true);
    const output = firstToolUse(
      response.content,
      (name) => name === outputTool.name,
    );
    if (output) toolInput = output.input;
  }

  const costUsd = estimateCost({
    catalogModel: resolved.catalogModel,
    inputTokens,
    outputTokens,
    cacheUsage: cachedSystem
      ? { cacheCreationInputTokens, cacheReadInputTokens }
      : undefined,
  });
  const usage = { inputTokens, outputTokens, costUsd };
  logLlmUsage({
    llmModel: resolved.id,
    // Cached reads are billed separately and excluded from input_tokens; fold
    // them back in so usage reporting reflects the real prompt size.
    inputTokens: inputTokens + cacheCreationInputTokens + cacheReadInputTokens,
    outputTokens,
    costUsd,
    systemPrompt: logSystemPrompt ?? system,
    userPrompt: logUserPrompt ?? prompt,
    source,
  });

  return { input: toolInput, usage, rounds };
}

export interface GenerateJsonRequest extends LlmRequestContext {
  /** Defaults to the configured semantic model. */
  model?: string;
  system: string;
  user: string;
  /** Optional redacted replacement stored in usage logs. */
  logUserPrompt?: string;
  temperature?: number;
}

export interface JsonResult<T> {
  /** Parsed JSON object, or null when the content wasn't parseable. */
  json: T | null;
  content: string;
  usage: LlmUsageResult;
}

function parseJsonObject<T>(text: string): T | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as T;
  } catch {
    return null;
  }
}

/**
 * JSON-object generation over Gateway Chat Completions. Transport failures
 * and empty responses throw; unparseable content resolves with json: null so
 * each caller keeps its own failure policy.
 */
export async function generateJson<T>({
  purpose,
  source,
  model,
  system,
  user,
  logUserPrompt,
  temperature,
}: GenerateJsonRequest): Promise<JsonResult<T>> {
  const chosen = model ?? (await getSemanticModel());
  const subscription = parseSubscriptionModel(chosen);
  if (subscription) {
    const result = await subscriptionText({
      target: subscription,
      system: `${system}\n\nRespond with one JSON object and nothing else.`,
      content: [{ type: "text", text: user }],
    });
    await logLlmUsage({
      llmModel: chosen,
      ...result.usage,
      costUsd: 0,
      systemPrompt: system,
      userPrompt: logUserPrompt ?? user,
      source,
    });
    return {
      json: parseJsonObject<T>(result.text),
      content: result.text,
      usage: { ...result.usage, costUsd: 0 },
    };
  }
  const resolved = await resolveModel({ model: chosen, purpose });

  const result = await requestChatCompletion({
    model: resolved.id,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature,
    jsonObject: true,
  });

  const usage = {
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
    }),
  };

  await logLlmUsage({
    llmModel: resolved.id,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    systemPrompt: system,
    userPrompt: logUserPrompt ?? user,
    source,
  });

  return {
    json: parseJsonObject<T>(result.content),
    content: result.content,
    usage,
  };
}

export interface StructuredImage {
  data: Uint8Array;
  mediaType: string;
}

export interface GenerateStructuredRequest<T> extends LlmRequestContext {
  model: string;
  system: string;
  prompt: string;
  images?: readonly StructuredImage[];
  schema: FlexibleSchema<T>;
  /** Turns the provider's thinking down as far as the model allows. */
  fast?: boolean;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface StructuredResult<T> {
  output: T;
  model: string;
  usage: LlmUsageResult;
}

type ProviderOptions = NonNullable<
  Parameters<typeof generateTextOnce>[0]["providerOptions"]
>;

/**
 * Gemini 3 ignores the SDK's provider-neutral `reasoning` setting through the
 * Gateway — `none` and `minimal` still produced ~1 400 thinking tokens and
 * 13 s on a nutrition label — while its own `thinkingLevel` takes effect.
 * `low` is the floor every Gemini 3 model accepts; Flash refuses `minimal`.
 */
function fastProviderOptions(modelId: string): ProviderOptions | undefined {
  if (modelId.startsWith("google/gemini-3")) {
    return { google: { thinkingConfig: { thinkingLevel: "low" } } };
  }
  if (modelId.startsWith("google/gemini-2.5-flash")) {
    return { google: { thinkingConfig: { thinkingBudget: 0 } } };
  }
  return undefined;
}

/**
 * One structured answer from text and optional images, through the AI SDK.
 * The output is validated against `schema`; a response that does not match
 * throws, as do transport failures and the deadline.
 */
export async function generateStructured<T>({
  purpose,
  source,
  model,
  system,
  prompt,
  images = [],
  schema,
  fast = false,
  timeoutMs,
  signal,
}: GenerateStructuredRequest<T>): Promise<StructuredResult<T>> {
  const subscription = parseSubscriptionModel(model);
  if (subscription) {
    const deadline = AbortSignal.timeout(timeoutMs);
    const result = await subscriptionToolLoop({
      target: subscription,
      system,
      content: [
        { type: "text", text: prompt },
        ...images.map((image) => ({
          type: "file" as const,
          data: image.data,
          mediaType: image.mediaType,
        })),
      ],
      output: { name: "respond", schema },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    logLlmUsage({
      llmModel: model,
      ...result.usage,
      costUsd: 0,
      systemPrompt: system,
      userPrompt:
        images.length > 0 ? `${prompt}\n[${images.length} image(s)]` : prompt,
      source,
    });
    if (result.input === undefined)
      throw new LlmModelError("The model returned no structured answer.");
    return {
      output: result.input,
      model,
      usage: { ...result.usage, costUsd: 0 },
    };
  }
  const resolved = await resolveModel({
    model,
    purpose,
    requiredTags: images.length > 0 ? ["vision"] : [],
  });
  const deadline = AbortSignal.timeout(timeoutMs);

  const result = await generateTextOnce({
    model: await gatewayLanguageModel(resolved.id),
    system,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          ...images.map((image) => ({
            type: "file" as const,
            data: image.data,
            mediaType: image.mediaType,
          })),
        ],
      },
    ],
    output: Output.object({ schema }),
    providerOptions: fast ? fastProviderOptions(resolved.id) : undefined,
    maxRetries: 1,
    abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });

  const inputTokens = result.usage.inputTokens ?? 0;
  const outputTokens = result.usage.outputTokens ?? 0;
  const usage = {
    inputTokens,
    outputTokens,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens,
      outputTokens,
    }),
  };

  logLlmUsage({
    llmModel: resolved.id,
    inputTokens,
    outputTokens,
    costUsd: usage.costUsd,
    systemPrompt: system,
    userPrompt:
      images.length > 0 ? `${prompt}\n[${images.length} image(s)]` : prompt,
    source,
  });

  return { output: result.output, model: resolved.id, usage };
}

export interface GenerateStructuredWithToolsRequest<T>
  extends Omit<GenerateStructuredRequest<T>, "images"> {
  /** Executed in-process by the model's own loop; pass read-only tools only. */
  tools: ToolSet;
  maxSteps: number;
}

/**
 * `generateStructured` with a tool loop in front: the model may call `tools`
 * to gather data for up to `maxSteps` steps, then answers against `schema`.
 * Gateway models only; a subscription model has no AI SDK tool loop here.
 */
export async function generateStructuredWithTools<T>({
  purpose,
  source,
  model,
  system,
  prompt,
  schema,
  tools,
  maxSteps,
  fast = false,
  timeoutMs,
  signal,
}: GenerateStructuredWithToolsRequest<T>): Promise<StructuredResult<T>> {
  if (parseSubscriptionModel(model)) {
    throw new LlmModelError(
      "This operation needs a Gateway model; pick one in Models settings.",
    );
  }
  const resolved = await resolveModel({ model, purpose });
  const deadline = AbortSignal.timeout(timeoutMs);
  const result = await generateTextOnce({
    model: await gatewayLanguageModel(resolved.id),
    system,
    prompt,
    tools,
    stopWhen: isStepCount(maxSteps),
    output: Output.object({ schema }),
    providerOptions: fast ? fastProviderOptions(resolved.id) : undefined,
    maxRetries: 1,
    abortSignal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });

  const inputTokens = result.totalUsage.inputTokens ?? 0;
  const outputTokens = result.totalUsage.outputTokens ?? 0;
  const usage = {
    inputTokens,
    outputTokens,
    costUsd: estimateCost({
      catalogModel: resolved.catalogModel,
      inputTokens,
      outputTokens,
    }),
  };

  logLlmUsage({
    llmModel: resolved.id,
    inputTokens,
    outputTokens,
    costUsd: usage.costUsd,
    systemPrompt: system,
    userPrompt: prompt,
    source,
  });

  return { output: result.output, model: resolved.id, usage };
}

export interface CountTokensRequest {
  model: string;
  purpose: LlmPurpose;
  system: string;
  prompt: string;
}

export async function countTokens({
  model,
  purpose,
  system,
  prompt,
}: CountTokensRequest): Promise<number> {
  const resolved = await resolveModel({ model, purpose });
  const client = await getGatewayAnthropicClient();
  const { input_tokens } = await client.messages.countTokens({
    model: resolved.id as Anthropic.Model,
    system,
    messages: [{ role: "user", content: prompt }],
  });
  return input_tokens;
}

export interface StreamTextRequest extends LlmRequestContext {
  model: string;
  system: string;
  prompt: string;
  enableCache?: boolean;
}

/**
 * Basic text SSE stream (`delta`/`done`/`error` events) with the existing
 * token-count preflight to bound max_tokens against the context window.
 */
export async function streamText({
  purpose,
  source,
  model,
  system,
  prompt,
  enableCache = false,
}: StreamTextRequest): Promise<ReadableStream> {
  const resolved = await resolveModel({ model, purpose });
  const client = await getGatewayAnthropicClient();
  const limits = getModelLimits(resolved.catalogModel);

  const { input_tokens: inputTokens } = await client.messages.countTokens({
    model: resolved.id as Anthropic.Model,
    system,
    messages: [{ role: "user", content: prompt }],
  });
  const maxTokens = Math.max(
    Math.min(limits.maxOutput, limits.contextWindow - inputTokens),
    1,
  );

  const stream = client.messages.stream({
    model: resolved.id as Anthropic.Model,
    max_tokens: maxTokens,
    // `cache_control` is a content-block field, not a top-level one; setting it
    // on the request was silently ignored, so `enableCache` cached nothing.
    system: enableCache
      ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }]
      : system,
    messages: [{ role: "user", content: prompt }],
  });

  const catalogModel = resolved.catalogModel;
  const modelId = resolved.id;
  let outputTokens = 0;

  return new ReadableStream({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (data: object) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      try {
        stream.on("text", (delta: string) => {
          send({ type: "delta", text: delta });
        });

        const finalMessage = await stream.finalMessage();
        outputTokens = finalMessage.usage.output_tokens;
        const actualInputTokens = finalMessage.usage.input_tokens;
        const cacheCreationInputTokens =
          finalMessage.usage.cache_creation_input_tokens ?? 0;
        const cacheReadInputTokens =
          finalMessage.usage.cache_read_input_tokens ?? 0;

        const cacheUsage: CacheUsage | undefined = enableCache
          ? { cacheCreationInputTokens, cacheReadInputTokens }
          : undefined;

        const costUsd = estimateCost({
          catalogModel,
          inputTokens: actualInputTokens,
          outputTokens,
          cacheUsage,
        });

        send({
          type: "done",
          usage: {
            inputTokens: actualInputTokens,
            outputTokens,
            ...(enableCache
              ? { cacheCreationInputTokens, cacheReadInputTokens }
              : {}),
            costUsd,
            model: modelId,
          },
        });

        controller.close();

        // Fire-and-forget usage logging
        logLlmUsage({
          llmModel: modelId,
          inputTokens: actualInputTokens,
          outputTokens,
          costUsd,
          systemPrompt: system,
          userPrompt: prompt,
          source,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Stream error";
        try {
          send({ type: "error", error: message });
          controller.close();
        } catch {
          // Controller may already be closed
        }
      }
    },
    cancel() {
      stream.abort();
    },
  });
}

export interface AgentTurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costUsd: number;
  contextWindow: number;
}

export interface AgentTurnEnd {
  usage: AgentTurnUsage;
  finishReason: string;
}

export type AgentToolApprovalPolicy = (call: {
  toolName: string;
  input: unknown;
}) => ToolApprovalStatus | undefined;

export interface AgentTurnRequest extends LlmRequestContext {
  model: string;
  instructions: string;
  /** Redacted replacement for usage logs when the instructions carry private context. */
  logInstructions?: string;
  messages: ModelMessage[];
  tools: ToolSet;
  toolApproval?: AgentToolApprovalPolicy;
  webSearch?: boolean;
  webFetch?: boolean;
  thinkLonger?: boolean;
  abortSignal?: AbortSignal;
  /** Text of the turn's request, for the usage log. */
  logPrompt?: string;
  onTurnEnd?: (end: AgentTurnEnd) => void | Promise<void>;
}

export interface AgentTurn {
  result: Pick<ReturnType<typeof streamTextTurn<ToolSet>>, "stream">;
  modelId: string;
  contextWindow: number;
  /** Usage and cost for a finished stream's total, in the shape the UI shows. */
  describeUsage: (usage: LanguageModelUsage) => AgentTurnUsage;
}

function modelMessagesContainImages(messages: ModelMessage[]): boolean {
  return messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some(
        (part) =>
          part.type === "file" &&
          typeof part.mediaType === "string" &&
          part.mediaType.startsWith("image"),
      ),
  );
}

/**
 * The agent loop for chat, background runs, scheduled tasks and the LaTeX
 * agent. It has no step ceiling: the turn ends when the model stops calling
 * tools, or when the caller aborts. Capability validation happens before any
 * stream opens, so an incompatible model is a plain error to the caller, never
 * a broken stream.
 */
export async function streamAgentTurn({
  purpose,
  source,
  model,
  instructions,
  logInstructions,
  messages,
  tools,
  toolApproval,
  webSearch = false,
  webFetch = false,
  thinkLonger = false,
  abortSignal,
  logPrompt,
  onTurnEnd,
}: AgentTurnRequest): Promise<AgentTurn> {
  // Before the subscription check: an active subscription takes over any id it
  // does not recognise.
  const local = parseLocalModel(model);
  if (local) {
    const contextWindow = await localContextWindow(local);
    const describeUsage = (usage: LanguageModelUsage): AgentTurnUsage => ({
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cacheReadTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? 0,
      reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? 0,
      costUsd: 0,
      contextWindow,
    });
    const result = streamTextTurn<ToolSet>({
      model: localLanguageModel(local),
      instructions,
      messages,
      tools,
      ...(toolApproval
        ? {
            toolApproval: ({
              toolCall,
            }: {
              toolCall: { toolName: string; input: unknown };
            }) =>
              toolApproval({
                toolName: toolCall.toolName,
                input: toolCall.input,
              }),
          }
        : {}),
      stopWhen: () => false,
      maxOutputTokens: LOCAL_MAX_OUTPUT_TOKENS,
      maxRetries: 2,
      abortSignal,
      onEnd: async ({ totalUsage, finishReason }) => {
        const usage = describeUsage(totalUsage);
        await logLlmUsage({
          llmModel: model,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: 0,
          systemPrompt: logInstructions ?? instructions,
          userPrompt: logPrompt ?? "",
          source,
        });
        await onTurnEnd?.({ usage, finishReason });
      },
    });
    return {
      result,
      modelId: model,
      contextWindow,
      describeUsage,
    };
  }
  // An explicit subscription id picks its provider. A Gateway id while a
  // subscription is active runs on that subscription, so a stale selection
  // never starts charging Gateway credits.
  const explicit = model ? parseSubscriptionModel(model) : null;
  const selection = explicit
    ? explicit
    : await subscriptionSelection().then((current) => ({
        provider: current.provider,
        model: current.model,
      }));
  if (selection.provider === "claude-code") {
    const stored = await claudeSubscriptionCredential();
    const credential = {
      token: stored.token,
      model: selection.model ?? stored.model,
    };
    const { streamClaudeSubscriptionTurn } = await import(
      "@/lib/llm-transports/claude-subscription"
    );
    return streamClaudeSubscriptionTurn({
      model: credential.model,
      token: credential.token,
      thinkLonger,
      instructions,
      messages,
      tools,
      toolApproval,
      abortSignal,
      onTurnEnd: async (end) => {
        await logLlmUsage({
          llmModel: `claude-code/${credential.model}`,
          inputTokens: end.usage.inputTokens,
          outputTokens: end.usage.outputTokens,
          costUsd: 0,
          systemPrompt: logInstructions ?? instructions,
          userPrompt: logPrompt ?? "",
          source,
        });
        await onTurnEnd?.(end);
      },
    });
  }
  if (selection.provider === "chatgpt") {
    if (!selection.model)
      throw new LlmModelError("Choose a ChatGPT model in Models settings.");
    const modelId = `chatgpt/${selection.model}`;
    const describeUsage = (usage: LanguageModelUsage): AgentTurnUsage => ({
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      cacheReadTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.inputTokenDetails.cacheWriteTokens ?? 0,
      reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? 0,
      costUsd: 0,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
    });
    const subscriptionTools: ToolSet = {
      ...chatgptSubscriptionTools(tools),
      ...(webSearch ? { web_search: createOpenAI().tools.webSearch({}) } : {}),
    };
    const result = streamTextTurn<ToolSet>({
      model: chatgptSubscriptionModel(selection.model),
      instructions,
      messages,
      tools: subscriptionTools,
      ...(toolApproval
        ? {
            toolApproval: ({
              toolCall,
            }: {
              toolCall: { toolName: string; input: unknown };
            }) =>
              toolApproval({
                toolName: toolCall.toolName,
                input: toolCall.input,
              }),
          }
        : {}),
      providerOptions: {
        openai: { store: false, systemMessageMode: "developer" },
      },
      stopWhen: () => false,
      maxRetries: 0,
      abortSignal,
      onEnd: async ({ totalUsage, finishReason }) => {
        const usage = describeUsage(totalUsage);
        await logLlmUsage({
          llmModel: modelId,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          costUsd: 0,
          systemPrompt: logInstructions ?? instructions,
          userPrompt: logPrompt ?? "",
          source,
        });
        await onTurnEnd?.({ usage, finishReason });
      },
    });
    return {
      result,
      modelId,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      describeUsage,
    };
  }
  const requestedModel = resolveLegacyAlias(model);
  const nativeSearch = isAnthropicModel(requestedModel);
  const requiredTags = [
    ...(Object.keys(tools).length > 0 ? ["tool-use"] : []),
    ...(webSearch && nativeSearch ? ["web-search"] : []),
    ...(modelMessagesContainImages(messages) ? ["vision"] : []),
  ];
  const resolved = await resolveModel({ model, purpose, requiredTags });
  const limits = getModelLimits(resolved.catalogModel);
  const adaptive = ADAPTIVE_THINKING_MODELS.has(resolved.id);
  // Not every model takes a reasoning effort — `anthropic/claude-3-haiku` and
  // `deepseek/deepseek-v3.2` carry no `reasoning` tag — and sending one to a
  // model that has none is an error, not a setting it ignores. A cold catalog
  // reads as "no": losing the effort costs a less thorough turn, sending it
  // blind costs the turn.
  const supportsReasoning =
    resolved.catalogModel?.tags.includes("reasoning") ?? false;
  const allTools: ToolSet = {
    ...tools,
    ...(await providerTools(resolved.id, { webSearch, webFetch })),
  };

  const describeUsage = (usage: LanguageModelUsage): AgentTurnUsage => {
    const cacheReadTokens = usage.inputTokenDetails.cacheReadTokens ?? 0;
    const cacheWriteTokens = usage.inputTokenDetails.cacheWriteTokens ?? 0;
    const inputTokens = usage.inputTokens ?? 0;
    const outputTokens = usage.outputTokens ?? 0;
    const uncachedInput =
      usage.inputTokenDetails.noCacheTokens ??
      Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
    return {
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens: usage.outputTokenDetails.reasoningTokens ?? 0,
      costUsd: estimateCost({
        catalogModel: resolved.catalogModel,
        inputTokens: uncachedInput,
        outputTokens,
        cacheUsage: {
          cacheCreationInputTokens: cacheWriteTokens,
          cacheReadInputTokens: cacheReadTokens,
        },
      }),
      contextWindow: limits.contextWindow,
    };
  };

  const result = streamTextTurn<ToolSet>({
    model: await gatewayLanguageModel(resolved.id),
    instructions,
    messages,
    tools: allTools,
    ...(toolApproval
      ? {
          toolApproval: ({
            toolCall,
          }: {
            toolCall: { toolName: string; input: unknown };
          }) =>
            toolApproval({
              toolName: toolCall.toolName,
              input: toolCall.input,
            }),
        }
      : {}),
    // The SDK default is one step; the loop runs until the model stops itself.
    stopWhen: () => false,
    maxOutputTokens: limits.maxOutput,
    // Thinking is on by default, not only behind "Think longer": the chat
    // streams reasoning as it arrives and it is the most useful thing on
    // screen while a long turn runs. An adaptive model decides its own budget
    // from `providerOptions` below and must not be given an effort as well.
    ...(adaptive || !supportsReasoning
      ? {}
      : { reasoning: thinkLonger ? ("xhigh" as const) : ("medium" as const) }),
    providerOptions: {
      anthropic: {
        cacheControl: { type: "ephemeral" },
        ...(adaptive
          ? {
              thinking: { type: "adaptive" },
              ...(thinkLonger ? { effort: "max" } : {}),
            }
          : {}),
      },
    },
    maxRetries: 4,
    abortSignal,
    onEnd: async ({ totalUsage, finishReason }) => {
      const usage = describeUsage(totalUsage);
      await logLlmUsage({
        llmModel: resolved.id,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: usage.costUsd,
        systemPrompt: logInstructions ?? instructions,
        userPrompt: logPrompt ?? "",
        source,
      });
      await onTurnEnd?.({ usage, finishReason });
    },
  });

  return {
    result,
    modelId: resolved.id,
    contextWindow: limits.contextWindow,
    describeUsage,
  };
}

// Catalog listing is re-exported so API routes depend only on the service.
export { type GatewayModel, listLocalModels, listModels, type ModelFilter };
