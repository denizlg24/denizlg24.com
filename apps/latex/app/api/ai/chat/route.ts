import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  streamText,
  toUIMessageStream,
} from "ai";
import { z } from "zod";

import { accessFor, checkPayer, explainAiError } from "@/lib/ai/access";
import {
  type AssistantMessage,
  assistantTools,
  contextSchema,
  describeContext,
  INSTRUCTIONS,
} from "@/lib/ai/assistant";
import { CREDITS } from "@/lib/ai/providers";
import { openTab } from "@/lib/billing/meter";
import { HttpError, limit, requireRole, route } from "@/lib/http/route";

const bodySchema = z.object({
  project: z.uuid(),
  model: z.string().max(200),
  context: contextSchema,
  messages: z.array(z.json()).min(1).max(200),
});
const MAX_BODY = 2_000_000;
/** About what the tools add to every turn. */
const TOOL_CHARACTERS = 6_000;

export const POST = route(async (request, viewer) => {
  limit(`ai:${viewer.id}`, 60);
  const text = await request.text();
  if (text.length > MAX_BODY)
    throw new HttpError(413, "This conversation is too long. Start a new one.");
  const body = bodySchema.parse(JSON.parse(text));
  await requireRole(body.project, viewer, "view");
  const checked = await safeValidateUIMessages<AssistantMessage>({
    messages: body.messages,
    tools: assistantTools,
  });
  if (!checked.success)
    throw new HttpError(400, "This conversation cannot be continued");
  const turn = {
    instructions: `${INSTRUCTIONS}\n\n${describeContext(body.context)}`,
    messages: await convertToModelMessages(checked.data, {
      tools: assistantTools,
      ignoreIncompleteToolCalls: true,
    }),
    tools: assistantTools,
    maxRetries: 1,
  };
  if (body.model === CREDITS) {
    // The provider fetches these and bills for what it finds in them.
    if (
      checked.data.some(({ parts }) =>
        parts.some(({ type }) => type === "file"),
      )
    )
      throw new HttpError(400, "The assistant cannot read attachments");
    const tab = await openTab(
      viewer.id,
      "assistant",
      TOOL_CHARACTERS +
        turn.instructions.length +
        JSON.stringify(turn.messages).length,
    );
    const result = streamText({
      ...turn,
      model: tab.model,
      providerOptions: tab.providerOptions,
      maxOutputTokens: tab.maxOutputTokens,
      timeout: { totalMs: 10 * 60_000 },
      onError: async ({ error }) => {
        console.error("ai: our assistant failed", error);
        await tab.cancel();
      },
      onAbort: () => tab.cancel(),
      onFinish: ({ providerMetadata, totalUsage }) =>
        tab.settle(providerMetadata, totalUsage),
    });
    // Read to its end even when the reader leaves, so it is paid for.
    void result.consumeStream();
    return createUIMessageStreamResponse({
      stream: toUIMessageStream({
        stream: result.stream,
        onError: (error) => explainAiError(error, true),
      }),
    });
  }
  const access = await accessFor(viewer.id, body.model);
  const result = streamText({
    ...turn,
    model: access.model,
    providerOptions: access.providerOptions,
    abortSignal: request.signal,
    onError: ({ error }) =>
      console.error("ai: chat failed", error instanceof Error && error.name),
    onFinish: ({ providerMetadata }) =>
      checkPayer(viewer.id, access, providerMetadata),
  });
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream,
      onError: explainAiError,
    }),
  });
});
