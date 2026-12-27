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
import { HttpError, limit, requireRole, route } from "@/lib/http/route";

const bodySchema = z.object({
  project: z.uuid(),
  model: z.string().max(200),
  context: contextSchema,
  messages: z.array(z.json()).min(1).max(200),
});
const MAX_BODY = 2_000_000;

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
  const access = await accessFor(viewer.id, body.model);
  const result = streamText({
    model: access.model,
    providerOptions: access.providerOptions,
    instructions: `${INSTRUCTIONS}\n\n${describeContext(body.context)}`,
    messages: await convertToModelMessages(checked.data, {
      tools: assistantTools,
      ignoreIncompleteToolCalls: true,
    }),
    tools: assistantTools,
    maxRetries: 1,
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
