import { createAnthropic } from "@ai-sdk/anthropic";
import {
  type LlmCatalogModel,
  localModelId,
  localModelsUpstreamSchema,
} from "@repo/schemas";
import { LlmConfigurationError, LlmTransportError } from "@/lib/llm-errors";

const DEFAULT_URL = "https://llms.denizlg24.com";
const LIST_TIMEOUT_MS = 5_000;

const DEFAULT_CONTEXT_WINDOW = 131_072;
export const LOCAL_MAX_OUTPUT_TOKENS = 16_384;

function config(): { url: string; apiKey: string } | null {
  const apiKey = process.env.LLM_GATEWAY_API_KEY?.trim();
  if (!apiKey) return null;
  const url = process.env.LLM_GATEWAY_URL?.trim() || DEFAULT_URL;
  return { url: url.replace(/\/$/, ""), apiKey };
}

/** The Messages dialect, because the Chat Completions provider drops reasoning. */
export function localLanguageModel(model: string) {
  const gateway = config();
  if (!gateway)
    throw new LlmConfigurationError(
      "LLM_GATEWAY_API_KEY is not set; local models cannot run.",
    );
  return createAnthropic({
    baseURL: `${gateway.url}/v1`,
    authToken: gateway.apiKey,
  })(model);
}

/** Empty without a key, so a deployment without the gateway offers no local models. */
export async function listLocalModels(): Promise<LlmCatalogModel[]> {
  const gateway = config();
  if (!gateway) return [];
  const response = await fetch(`${gateway.url}/v1/models`, {
    headers: { authorization: `Bearer ${gateway.apiKey}` },
    cache: "no-store",
    signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new LlmTransportError(
      `Local model listing failed: ${response.status}`,
      response.status,
    );
  const { data } = localModelsUpstreamSchema.parse(await response.json());
  return data.map((model) => ({
    id: localModelId(model.id),
    name: model.id,
    creator: "local",
    contextWindow: model.context_length ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens: LOCAL_MAX_OUTPUT_TOKENS,
    tags: ["tool-use", "reasoning"],
  }));
}

/** Only sizes the usage meter, so a failed listing must not fail the turn. */
export async function localContextWindow(model: string): Promise<number> {
  const models = await listLocalModels().catch(() => []);
  return (
    models.find((entry) => entry.id === localModelId(model))?.contextWindow ??
    DEFAULT_CONTEXT_WINDOW
  );
}
