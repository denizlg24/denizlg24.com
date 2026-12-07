import "server-only";

import type {
  RealtimeFunctionToolWire,
  VoiceTurnEvent,
  VoiceTurnItem,
  VoiceTurnRequest,
} from "@repo/schemas";
import {
  type AssistantContent,
  type FilePart,
  jsonSchema,
  type ModelMessage,
  type ToolSet,
  tool,
  type UserContent,
} from "ai";
import { getJarvisVoiceModel } from "@/lib/llm-model-settings";
import { streamVoiceTurn } from "@/lib/llm-service";

/** What the model reads when the phone asks Jarvis to speak first. */
const SPEAK_FIRST = "(The session has just opened. Speak first.)";

function declaredTools(tools: readonly RealtimeFunctionToolWire[]): ToolSet {
  const set: ToolSet = {};
  for (const entry of tools) {
    set[entry.name] = tool({
      ...(entry.description ? { description: entry.description } : {}),
      inputSchema: jsonSchema(entry.parameters),
    });
  }
  return set;
}

function parseArguments(raw: string): unknown {
  try {
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function imagePart(dataUrl: string): FilePart | null {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/.exec(dataUrl);
  if (!match?.[1] || !match[2]) return null;
  return { type: "file", mediaType: match[1], data: match[2] };
}

/**
 * The realtime conversation as AI SDK messages. A call the phone has not
 * answered yet is dropped with its partner, since every provider refuses a
 * tool call without a result; consecutive assistant text and calls form one
 * assistant message, consecutive results one tool message.
 */
export function voiceTurnMessages(
  items: readonly VoiceTurnItem[],
): ModelMessage[] {
  const answered = new Set(
    items.flatMap((item) =>
      item.type === "function_call_output" ? [item.callId] : [],
    ),
  );
  const names = new Map<string, string>();
  for (const item of items) {
    if (item.type === "function_call" && answered.has(item.callId)) {
      names.set(item.callId, item.name);
    }
  }

  const messages: ModelMessage[] = [];
  const last = () => messages[messages.length - 1];
  for (const item of items) {
    if (item.type === "message" && item.role === "user") {
      const content: Exclude<UserContent, string> = [];
      if (item.text.trim()) content.push({ type: "text", text: item.text });
      for (const image of item.images ?? []) {
        const part = imagePart(image);
        if (part) content.push(part);
      }
      if (content.length > 0) messages.push({ role: "user", content });
      continue;
    }
    if (item.type === "function_call_output") {
      const name = names.get(item.callId);
      if (!name) continue;
      const part = {
        type: "tool-result" as const,
        toolCallId: item.callId,
        toolName: name,
        output: { type: "text" as const, value: item.output },
      };
      const previous = last();
      if (previous?.role === "tool") previous.content.push(part);
      else messages.push({ role: "tool", content: [part] });
      continue;
    }
    let part: Exclude<AssistantContent, string>[number] | null = null;
    if (item.type === "message" && item.text.trim()) {
      part = { type: "text", text: item.text };
    } else if (item.type === "function_call" && names.has(item.callId)) {
      part = {
        type: "tool-call",
        toolCallId: item.callId,
        toolName: item.name,
        input: parseArguments(item.arguments),
      };
    }
    if (!part) continue;
    const previous = last();
    if (previous?.role === "assistant" && Array.isArray(previous.content)) {
      previous.content.push(part);
    } else {
      messages.push({ role: "assistant", content: [part] });
    }
  }

  const first = messages[0];
  if (first?.role !== "user") {
    messages.unshift({ role: "user", content: SPEAK_FIRST });
  }
  return messages;
}

function lastSpoken(items: readonly VoiceTurnItem[]): string {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.type === "message" && item.role === "user" && item.text.trim()) {
      return item.text.trim();
    }
  }
  return SPEAK_FIRST;
}

/** One voice turn as NDJSON: text deltas, then the tool calls it made, then `done`. */
export async function voiceTurnStream(
  conversationId: string,
  request: VoiceTurnRequest,
  signal: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  // The speech service hanging up must stop the model, not only the response body.
  const aborter = new AbortController();
  const abortSignal = AbortSignal.any([signal, aborter.signal]);
  const result = await streamVoiceTurn({
    purpose: "jarvis-voice",
    source: `jarvis-voice:${conversationId}`,
    model: await getJarvisVoiceModel(),
    instructions: request.instructions,
    messages: voiceTurnMessages(request.items),
    tools: declaredTools(request.tools),
    abortSignal,
    logPrompt: lastSpoken(request.items),
  });
  const encoder = new TextEncoder();
  const line = (event: VoiceTurnEvent) =>
    encoder.encode(`${JSON.stringify(event)}\n`);
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const part of result.stream) {
          if (part.type === "text-delta" && part.text) {
            controller.enqueue(line({ type: "text", text: part.text }));
          } else if (part.type === "tool-call") {
            controller.enqueue(
              line({
                type: "tool-call",
                callId: part.toolCallId,
                name: part.toolName,
                arguments: JSON.stringify(part.input ?? {}),
              }),
            );
          } else if (part.type === "error") {
            const message =
              part.error instanceof Error
                ? part.error.message
                : String(part.error);
            controller.enqueue(line({ type: "error", message }));
          }
        }
        controller.enqueue(line({ type: "done" }));
      } catch (error) {
        if (!abortSignal.aborted) {
          controller.enqueue(
            line({
              type: "error",
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed by a cancel.
        }
      }
    },
    cancel() {
      aborter.abort();
    },
  });
}
