import type { ModelInput } from "@repo/llm-core/contract";

/** A new model with nothing to copy: one local engine, one slot. */
export const BLANK_MODEL: ModelInput = {
  id: "",
  description: "",
  aliases: [],
  enabled: true,
  upstreamUrl: "http://127.0.0.1:8080",
  upstreamModel: "",
  upstreamKeyEnv: null,
  contextWindow: 131_072,
  maxOutputTokens: null,
  concurrency: 1,
  maxQueue: 50,
  queueTimeoutMs: 600_000,
  inputPrice: 0,
  cachedInputPrice: 0,
  outputPrice: 0,
  defaultParams: {},
};
