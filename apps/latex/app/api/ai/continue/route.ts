import { generateText } from "ai";
import { z } from "zod";

import { accessFor, checkPayer, explainAiError } from "@/lib/ai/access";
import { CONTINUE_INSTRUCTIONS } from "@/lib/ai/assistant";
import { CREDITS } from "@/lib/ai/providers";
import { openTab } from "@/lib/billing/meter";
import { HttpError, limit, route } from "@/lib/http/route";

const bodySchema = z.object({
  model: z.string().max(200),
  before: z.string().max(4_000),
  after: z.string().max(1_500),
});

/** Asked for after most pauses in typing, so its limit is its own. */
export const POST = route(async (request, viewer) => {
  limit(`continue:${viewer.id}`, 120);
  const { model, before, after } = bodySchema.parse(await request.json());
  const text = {
    instructions: CONTINUE_INSTRUCTIONS,
    prompt: `${before}<cursor/>${after}`,
    maxRetries: 0,
  };
  if (model === CREDITS) {
    const tab = await openTab(
      viewer.id,
      "completions",
      text.instructions.length + text.prompt.length,
    );
    try {
      const answer = await generateText({
        ...text,
        model: tab.model,
        providerOptions: tab.providerOptions,
        maxOutputTokens: tab.maxOutputTokens,
        timeout: { totalMs: 20_000 },
      });
      await tab.settle(answer.providerMetadata, answer.usage);
      return Response.json({ text: answer.text });
    } catch (error) {
      await tab.cancel();
      console.error("ai: our completions failed", error);
      throw new HttpError(502, explainAiError(error, true));
    }
  }
  const access = await accessFor(viewer.id, model);
  try {
    const answer = await generateText({
      ...text,
      model: access.model,
      providerOptions: access.providerOptions,
      abortSignal: request.signal,
    });
    await checkPayer(viewer.id, access, answer.providerMetadata);
    return Response.json({ text: answer.text });
  } catch (error) {
    throw new HttpError(502, explainAiError(error));
  }
});
