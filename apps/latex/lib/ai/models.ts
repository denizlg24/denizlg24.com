import "server-only";

import { z } from "zod";

import {
  CREDENTIAL_PROVIDERS,
  type ModelInfo,
  type ModelProvider,
} from "./providers";

const price = z.coerce.number().optional().catch(undefined);
const listSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      type: z.string(),
      released: z.number().optional().catch(undefined),
      context_window: z.number().catch(0),
      tags: z.array(z.string()).optional().catch(undefined),
      pricing: z
        .object({ input: price, output: price })
        .optional()
        .catch(undefined),
    }),
  ),
});

const HOUR = 3_600_000;
const PER_PROVIDER = 12;
let held: { at: number; models: ModelInfo[] } | null = null;

const providerOf = (id: string): ModelProvider | null =>
  CREDENTIAL_PROVIDERS.find(
    (provider): provider is ModelProvider =>
      provider !== "gateway" && id.startsWith(`${provider}/`),
  ) ?? null;

/** The gateway's own list: names and prices are never written down here. */
export async function listModels(): Promise<ModelInfo[]> {
  if (held && Date.now() - held.at < HOUR) return held.models;
  try {
    const response = await fetch("https://ai-gateway.vercel.sh/v1/models", {
      signal: AbortSignal.timeout(8_000),
    });
    const { data } = listSchema.parse(await response.json());
    const usable = data
      .filter(
        (model) =>
          model.type === "language" &&
          model.tags?.includes("tool-use") &&
          !/-(?:batch|fast|ultrafast)$/.test(model.id),
      )
      .sort((a, b) => (b.released ?? 0) - (a.released ?? 0));
    const taken = new Map<ModelProvider, number>();
    const models: ModelInfo[] = [];
    for (const model of usable) {
      const provider = providerOf(model.id);
      if (!provider) continue;
      const count = taken.get(provider) ?? 0;
      if (count >= PER_PROVIDER) continue;
      taken.set(provider, count + 1);
      const million = (value: number | undefined) =>
        value === undefined ? null : value * 1_000_000;
      models.push({
        id: model.id,
        name: model.name,
        provider,
        input: million(model.pricing?.input),
        output: million(model.pricing?.output),
        context: model.context_window,
      });
    }
    held = { at: Date.now(), models };
    return models;
  } catch (error) {
    console.error("ai: could not list models", error);
    return held?.models ?? [];
  }
}
