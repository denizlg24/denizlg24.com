import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  type ChatTransport,
  convertToModelMessages,
  DefaultChatTransport,
  generateText,
  streamText,
  toUIMessageStream,
} from "ai";
import { z } from "zod";

import { getJson } from "@/lib/api";
import {
  type AssistantMessage,
  assistantTools,
  CONTINUE_INSTRUCTIONS,
  describeContext,
  type EditorContext,
  INSTRUCTIONS,
} from "./assistant";
import type { Choice } from "./choice";
import { tidyCompletion } from "./completion";
import { OLLAMA_URL } from "./ollama";

const ollama = createOpenAICompatible({
  name: "ollama",
  baseURL: `${OLLAMA_URL}/v1`,
});

const LOCAL_TROUBLE =
  "Ollama did not answer. Check that it is running, then try again.";

/** Sends each turn to whichever model is chosen at that moment. */
export function assistantTransport(options: {
  project: string;
  choice: () => Choice | null;
  context: () => EditorContext;
}): ChatTransport<AssistantMessage> {
  const hosted = new DefaultChatTransport<AssistantMessage>({
    api: "/api/ai/chat",
    prepareSendMessagesRequest: ({ messages }) => ({
      body: {
        project: options.project,
        model: options.choice()?.id,
        context: options.context(),
        messages,
      },
    }),
  });
  return {
    async sendMessages(request) {
      const choice = options.choice();
      if (choice?.where !== "local") return hosted.sendMessages(request);
      // From this browser to this computer: nothing passes through the server.
      const result = streamText({
        model: ollama(choice.id),
        instructions: `${INSTRUCTIONS}\n\n${describeContext(options.context())}`,
        messages: await convertToModelMessages(request.messages, {
          tools: assistantTools,
          ignoreIncompleteToolCalls: true,
        }),
        tools: assistantTools,
        maxRetries: 0,
        abortSignal: request.abortSignal,
        onError: () => undefined,
      });
      return toUIMessageStream({
        stream: result.stream,
        onError: () => LOCAL_TROUBLE,
      });
    },
    reconnectToStream: async () => null,
  };
}

export async function continueText(
  choice: Choice,
  before: string,
  after: string,
  signal: AbortSignal,
): Promise<string> {
  const near = { before: before.slice(-4_000), after: after.slice(0, 1_500) };
  if (choice.where !== "local") {
    const { text } = await getJson<{ text: string }>("/api/ai/continue", {
      method: "POST",
      json: { model: choice.id, ...near },
      signal,
    });
    return tidyCompletion(text, near.before, near.after);
  }
  const { text } = await generateText({
    model: ollama(choice.id),
    instructions: CONTINUE_INSTRUCTIONS,
    prompt: `${near.before}<cursor/>${near.after}`,
    maxRetries: 0,
    abortSignal: signal,
  });
  return tidyCompletion(text, near.before, near.after);
}

/** The server refuses with JSON, which the transport passes on as text. */
export function chatProblem(error: Error): string {
  try {
    const parsed = z
      .object({ error: z.string() })
      .safeParse(JSON.parse(error.message));
    if (parsed.success) return parsed.data.error;
  } catch {
    // Already a sentence.
  }
  return error.message || "The model did not answer. Try again.";
}
