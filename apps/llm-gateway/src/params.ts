import type { ModelParams } from "@repo/llm-core/contract";
import type { Dialect } from "./dialects/types";
import { GatewayError } from "./errors";
import { asNumber, asObject, type JsonObject, type JsonValue } from "./json";

const MERGED = [
  "temperature",
  "top_p",
  "top_k",
  "min_p",
  "presence_penalty",
  "frequency_penalty",
  "seed",
] as const;

const RECORDED = [
  ...MERGED,
  "max_tokens",
  "max_completion_tokens",
  "max_output_tokens",
  "n_predict",
  "n",
  "repeat_penalty",
  "reasoning_effort",
] as const;

// Every name the engine takes for the output bound: it lets some override
// others, so all of them are held to the cap.
const BOUNDS = [
  "max_tokens",
  "max_completion_tokens",
  "max_output_tokens",
  "n_predict",
] as const;
const MAX_LOGPROBS = 20;

function unsupported(message: string): GatewayError {
  return new GatewayError(400, "unsupported_parameter", message);
}

// An array holding numbers is one tokenised prompt; any other is a batch.
function promptCount(prompt: JsonValue | undefined): number {
  if (!Array.isArray(prompt)) return 1;
  return prompt.some((item) => typeof item === "number") ? 1 : prompt.length;
}

/** Refuses what would multiply the output past one capped answer. */
export function restrictParams(body: JsonObject, dialect: Dialect): void {
  for (const name of ["n", "best_of", "n_cmpl"]) {
    if ((asNumber(body[name]) ?? 0) > 1) {
      throw unsupported(`\`${name}\` above 1 is not supported`);
    }
  }
  if (dialect.endpoint === "completions" && promptCount(body.prompt) > 1) {
    throw unsupported("Only one prompt per request is supported");
  }
  for (const name of ["logprobs", "top_logprobs", "n_probs"]) {
    if ((asNumber(body[name]) ?? 0) > MAX_LOGPROBS) body[name] = MAX_LOGPROBS;
  }
}

/** Puts `defaults` under what the caller sent. */
export function applyParams(
  body: JsonObject,
  dialect: Dialect,
  defaults: ModelParams,
): void {
  for (const name of MERGED) {
    const value = defaults[name];
    if (value !== undefined && body[name] == null) body[name] = value;
  }
  const [field] = dialect.maxTokenFields;
  if (
    field &&
    defaults.max_tokens !== undefined &&
    BOUNDS.every((name) => body[name] == null)
  ) {
    body[field] = defaults.max_tokens;
  }

  const kwargs = asObject(body.chat_template_kwargs);
  const thinking: JsonValue | undefined =
    kwargs?.enable_thinking ?? body.enable_thinking ?? defaults.enable_thinking;
  delete body.enable_thinking;
  if (thinking !== undefined && thinking !== null) {
    body.chat_template_kwargs = { ...kwargs, enable_thinking: thinking };
  }
}

export function clampOutput(
  body: JsonObject,
  dialect: Dialect,
  cap: number,
): void {
  let lowest = cap;
  for (const name of BOUNDS) {
    if (body[name] == null) continue;
    const value = asNumber(body[name]);
    // llama.cpp reads -1 as unlimited.
    const bounded = value === undefined || value < 0 || value > cap;
    if (bounded) body[name] = cap;
    else lowest = Math.min(lowest, value);
  }
  const [field] = dialect.maxTokenFields;
  if (field && body[field] == null) body[field] = lowest;
}

export function sentParams(body: JsonObject): JsonObject {
  const params: JsonObject = {};
  for (const name of RECORDED) {
    const value = body[name];
    if (typeof value !== "object" && value !== undefined) params[name] = value;
  }
  const thinking = asObject(body.chat_template_kwargs)?.enable_thinking;
  if (typeof thinking === "boolean") params.enable_thinking = thinking;
  return params;
}
