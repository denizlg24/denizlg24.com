import {
  type ChatMessage,
  type ModelParams,
  messagesSchema,
  modelInputSchema,
  modelParamsSchema,
} from "@repo/llm-core/contract";
import { z } from "zod";

/** What the browser asks this app to run; the route turns it into a chat body. */
export const playgroundSchema = z.object({
  model: modelInputSchema.shape.id,
  messages: messagesSchema.or(z.array(z.never()).length(0)),
  params: modelParamsSchema,
  /** An untouched prompt goes by name, so its trace counts for that version. */
  prompt: z
    .object({
      name: z.string().max(64),
      version: z.number().int().positive(),
      variables: z.record(z.string().max(100), z.string().max(200_000)),
    })
    .nullable(),
});
export type PlaygroundInput = z.infer<typeof playgroundSchema>;

export interface PromptChoice {
  id: string;
  name: string;
  productionVersion: number | null;
  latestVersion: number;
  versions: {
    version: number;
    messages: ChatMessage[];
    params: ModelParams;
    modelId: string | null;
    note: string;
  }[];
}

export interface PlaygroundStart {
  model: string;
  messages: ChatMessage[];
  params: ModelParams;
  prompt: { id: string; version: number } | null;
}

/** A trace's recorded parameters, as far as the contract knows them. */
export function traceParams(recorded: { [key: string]: unknown }): ModelParams {
  const flat: Record<string, unknown> = {
    ...recorded,
    max_tokens:
      recorded.max_tokens ??
      recorded.max_completion_tokens ??
      recorded.max_output_tokens,
    enable_thinking:
      recorded.enable_thinking ??
      recorded["chat_template_kwargs.enable_thinking"],
  };
  const params: ModelParams = {};
  for (const key of Object.keys(modelParamsSchema.shape)) {
    const parsed = modelParamsSchema.safeParse({ [key]: flat[key] });
    if (parsed.success) Object.assign(params, parsed.data);
  }
  return params;
}
