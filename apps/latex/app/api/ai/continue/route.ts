import { generateText } from "ai";
import { z } from "zod";

import { accessFor, checkPayer, explainAiError } from "@/lib/ai/access";
import { CONTINUE_INSTRUCTIONS } from "@/lib/ai/assistant";
import { HttpError, limit, route } from "@/lib/http/route";

const bodySchema = z.object({
  model: z.string().max(200),
  before: z.string().max(4_000),
  after: z.string().max(1_500),
});

export const POST = route(async (request, viewer) => {
  limit(`ai:${viewer.id}`, 60);
  const { model, before, after } = bodySchema.parse(await request.json());
  const access = await accessFor(viewer.id, model);
  try {
    const { text, providerMetadata } = await generateText({
      model: access.model,
      providerOptions: access.providerOptions,
      instructions: CONTINUE_INSTRUCTIONS,
      prompt: `${before}<cursor/>${after}`,
      maxRetries: 0,
      abortSignal: request.signal,
    });
    await checkPayer(viewer.id, access, providerMetadata);
    return Response.json({ text });
  } catch (error) {
    throw new HttpError(502, explainAiError(error));
  }
});
