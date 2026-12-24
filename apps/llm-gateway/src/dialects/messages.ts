import { errorBody } from "../errors";
import {
  asNumber,
  asObject,
  asString,
  type JsonObject,
  type JsonValue,
  objects,
  parseJson,
} from "../json";
import type { Collector, ToolCall, Usage } from "./collector";
import { contentText, measure, messageText } from "./shared";
import type { Dialect } from "./types";

function anthropicUsage(value: JsonObject | undefined): Usage {
  const input = asNumber(value?.input_tokens);
  const read = asNumber(value?.cache_read_input_tokens);
  const written = asNumber(value?.cache_creation_input_tokens) ?? 0;
  return {
    prompt: input === undefined ? undefined : input + (read ?? 0) + written,
    cached: read,
    completion: asNumber(value?.output_tokens),
  };
}

function toolUse(collector: Collector, block: JsonObject): ToolCall {
  return collector.addTool(
    asString(block.id) ?? null,
    asString(block.name) ?? "",
  );
}

/**
 * A tool search answers with references, which the API expands itself. The
 * caller sends the found tools' definitions in `tools`, so naming them is enough.
 */
function withoutReference(part: JsonValue): JsonValue {
  const reference = asObject(part);
  return reference?.type === "tool_reference"
    ? {
        type: "text",
        text: `Tool loaded: ${asString(reference.tool_name) ?? "unknown"}`,
      }
    : part;
}

function withoutReferences(block: JsonValue): JsonValue {
  const result = asObject(block);
  return result?.type === "tool_result" && Array.isArray(result.content)
    ? { ...result, content: result.content.map(withoutReference) }
    : block;
}

export const messages: Dialect = {
  endpoint: "messages",
  family: "anthropic",
  path: "/v1/messages",
  maxTokenFields: ["max_tokens"],
  prepare(body) {
    if (!Array.isArray(body.messages)) return;
    body.messages = body.messages.map((item) => {
      const message = asObject(item);
      return message && Array.isArray(message.content)
        ? { ...message, content: message.content.map(withoutReferences) }
        : item;
    });
  },
  inputText: (body) =>
    measure(body, [
      { user: false, text: contentText(body.system) },
      ...objects(body.messages).map((message) => ({
        user: message.role === "user",
        text: messageText(message),
      })),
    ]),
  errorEvents: (error) =>
    `event: error\ndata: ${JSON.stringify(errorBody(error, "anthropic"))}\n\n`,

  reader(collector) {
    const blocks = new Map<number, JsonObject>();
    const tools = new Map<number, ToolCall>();
    let message: JsonObject = {};
    let usage: JsonObject = {};
    let stopReason: string | null = null;
    let timings: JsonObject | undefined;
    return {
      event(data) {
        const index = asNumber(data.index) ?? 0;
        const delta = asObject(data.delta);
        timings = asObject(data.timings) ?? timings;
        collector.addTimings(data.timings);
        switch (asString(data.type)) {
          case "message_start": {
            message = asObject(data.message) ?? {};
            usage = { ...usage, ...asObject(message.usage) };
            collector.addUsage(anthropicUsage(usage));
            break;
          }
          case "content_block_start": {
            const block = { ...asObject(data.content_block) };
            blocks.set(index, block);
            if (block.type === "tool_use") {
              tools.set(index, toolUse(collector, block));
            }
            break;
          }
          case "content_block_delta": {
            const block = blocks.get(index) ?? {};
            blocks.set(index, block);
            const text = asString(delta?.text);
            const thinking = asString(delta?.thinking);
            if (text !== undefined) {
              block.text = (asString(block.text) ?? "") + text;
              collector.addOutput(text);
            }
            if (thinking !== undefined) {
              block.thinking = (asString(block.thinking) ?? "") + thinking;
              collector.addReasoning(thinking);
            }
            const tool = tools.get(index);
            if (tool) {
              collector.addArguments(tool, asString(delta?.partial_json));
            }
            break;
          }
          case "message_delta":
            stopReason = asString(delta?.stop_reason) ?? stopReason;
            collector.finishReason = stopReason;
            usage = { ...usage, ...asObject(data.usage) };
            collector.addUsage(anthropicUsage(usage));
            break;
          case "message_stop":
            collector.complete = true;
            break;
          case "error":
            collector.fail(asObject(data.error));
            break;
          case undefined:
            if (data.error) collector.fail(asObject(data.error));
            break;
        }
      },
      assembled() {
        for (const [index, tool] of tools) {
          const block = blocks.get(index);
          if (block && tool.arguments) {
            block.input = parseJson(tool.arguments) ?? tool.arguments;
          }
        }
        const result: JsonObject = {
          ...message,
          type: "message",
          role: "assistant",
          content: [...blocks.values()],
          stop_reason: stopReason,
          usage,
        };
        if (timings) result.timings = timings;
        return result;
      },
    };
  },

  body(body, collector) {
    collector.addUsage(anthropicUsage(asObject(body.usage)));
    collector.addTimings(body.timings);
    for (const block of objects(body.content)) {
      if (block.type === "tool_use") {
        collector.addArguments(
          toolUse(collector, block),
          JSON.stringify(block.input ?? {}),
        );
      } else {
        collector.addReasoning(asString(block.thinking));
        collector.addOutput(asString(block.text));
      }
    }
    collector.finishReason = asString(body.stop_reason) ?? null;
  },
};
