import { errorBody, type GatewayError } from "../errors";
import {
  asNumber,
  asObject,
  asString,
  type JsonObject,
  objects,
} from "../json";
import type { Collector, ToolCall, Usage } from "./collector";
import { measure, messageText } from "./shared";
import type { Dialect } from "./types";

export function openaiUsage(value: JsonObject | undefined): Usage {
  return {
    prompt: asNumber(value?.prompt_tokens),
    completion: asNumber(value?.completion_tokens),
    cached: asNumber(asObject(value?.prompt_tokens_details)?.cached_tokens),
  };
}

export function chatErrorEvents(error: GatewayError): string {
  return `data: ${JSON.stringify(errorBody(error, "openai"))}\n\n`;
}

function envelope(data: JsonObject, into: JsonObject): void {
  for (const key of ["id", "created", "model", "system_fingerprint"]) {
    const value = data[key];
    if (value !== undefined) into[key] = value;
  }
}

interface Choice {
  content: string;
  reasoning: string;
  finishReason: string | null;
  tools: Map<number, ToolCall>;
}

export const chat: Dialect = {
  endpoint: "chat.completions",
  family: "openai",
  path: "/v1/chat/completions",
  maxTokenFields: ["max_tokens", "max_completion_tokens"],
  inputText: (body) =>
    measure(
      body,
      objects(body.messages).map((message) => ({
        user: message.role === "user",
        text: messageText(message),
      })),
    ),
  errorEvents: chatErrorEvents,

  reader(collector: Collector) {
    const meta: JsonObject = {};
    const choices = new Map<number, Choice>();
    let usage: JsonObject | undefined;
    let timings: JsonObject | undefined;
    return {
      event(data) {
        const error = asObject(data.error);
        if (error) return collector.fail(error);
        envelope(data, meta);
        usage = asObject(data.usage) ?? usage;
        timings = asObject(data.timings) ?? timings;
        collector.addUsage(openaiUsage(asObject(data.usage)));
        collector.addTimings(data.timings);
        for (const part of objects(data.choices)) {
          const index = asNumber(part.index) ?? 0;
          let choice = choices.get(index);
          if (!choice) {
            choice = {
              content: "",
              reasoning: "",
              finishReason: null,
              tools: new Map(),
            };
            choices.set(index, choice);
          }
          const delta = asObject(part.delta);
          const content = asString(delta?.content);
          const reasoning = asString(delta?.reasoning_content);
          choice.content += content ?? "";
          choice.reasoning += reasoning ?? "";
          collector.addReasoning(reasoning);
          collector.addOutput(content);
          for (const call of objects(delta?.tool_calls)) {
            const at = asNumber(call.index) ?? 0;
            const fn = asObject(call.function);
            let tool = choice.tools.get(at);
            if (!tool) {
              tool = collector.addTool(
                asString(call.id) ?? null,
                asString(fn?.name) ?? "",
              );
              choice.tools.set(at, tool);
            }
            collector.addArguments(tool, asString(fn?.arguments));
          }
          const finish = asString(part.finish_reason);
          if (finish) {
            choice.finishReason = finish;
            collector.finishReason = finish;
          }
        }
      },
      assembled() {
        const result: JsonObject = {
          ...meta,
          object: "chat.completion",
          choices: [...choices].map(([index, choice]) => {
            const message: JsonObject = {
              role: "assistant",
              content: choice.content,
            };
            if (choice.reasoning) message.reasoning_content = choice.reasoning;
            if (choice.tools.size > 0) {
              message.tool_calls = [...choice.tools.values()].map((tool) => ({
                id: tool.id,
                type: "function",
                function: { name: tool.name, arguments: tool.arguments },
              }));
            }
            return { index, message, finish_reason: choice.finishReason };
          }),
        };
        if (usage) result.usage = usage;
        if (timings) result.timings = timings;
        return result;
      },
    };
  },

  body(body, collector) {
    collector.addUsage(openaiUsage(asObject(body.usage)));
    collector.addTimings(body.timings);
    const [first] = objects(body.choices);
    const message = asObject(first?.message);
    collector.addReasoning(asString(message?.reasoning_content));
    collector.addOutput(asString(message?.content));
    for (const call of objects(message?.tool_calls)) {
      const fn = asObject(call.function);
      const tool = collector.addTool(
        asString(call.id) ?? null,
        asString(fn?.name) ?? "",
      );
      collector.addArguments(tool, asString(fn?.arguments));
    }
    collector.finishReason = asString(first?.finish_reason) ?? null;
  },
};
