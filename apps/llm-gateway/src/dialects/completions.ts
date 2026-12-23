import {
  asNumber,
  asObject,
  asString,
  isObject,
  type JsonObject,
  type JsonValue,
  objects,
} from "../json";
import { chatErrorEvents, openaiUsage } from "./chat";
import { measure } from "./shared";
import type { Dialect } from "./types";

/** Strings are text; each number of a tokenised prompt is one token. */
function readPrompt(value: JsonValue | undefined): {
  text: string;
  tokens: number;
} {
  if (typeof value === "string") return { text: value, tokens: 0 };
  if (typeof value === "number") return { text: "", tokens: 1 };
  if (isObject(value)) return readPrompt(value.prompt_string);
  let text = "";
  let tokens = 0;
  for (const item of Array.isArray(value) ? value : []) {
    const read = readPrompt(item);
    text += read.text;
    tokens += read.tokens;
  }
  return { text, tokens };
}

export const completions: Dialect = {
  endpoint: "completions",
  family: "openai",
  path: "/v1/completions",
  maxTokenFields: ["max_tokens"],
  inputText(body) {
    const { text, tokens } = readPrompt(body.prompt);
    return measure(body, [{ user: true, text }], tokens);
  },
  errorEvents: chatErrorEvents,

  reader(collector) {
    const meta: JsonObject = {};
    const choices = new Map<
      number,
      { text: string; finishReason: string | null }
    >();
    let usage: JsonObject | undefined;
    return {
      event(data) {
        const error = asObject(data.error);
        if (error) return collector.fail(error);
        for (const key of ["id", "created", "model"]) {
          const value = data[key];
          if (value !== undefined) meta[key] = value;
        }
        usage = asObject(data.usage) ?? usage;
        collector.addUsage(openaiUsage(asObject(data.usage)));
        collector.addTimings(data.timings);
        for (const part of objects(data.choices)) {
          const index = asNumber(part.index) ?? 0;
          const choice = choices.get(index) ?? {
            text: "",
            finishReason: null,
          };
          choices.set(index, choice);
          const text = asString(part.text);
          choice.text += text ?? "";
          collector.addOutput(text);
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
          object: "text_completion",
          choices: [...choices].map(([index, choice]) => ({
            index,
            text: choice.text,
            finish_reason: choice.finishReason,
          })),
        };
        if (usage) result.usage = usage;
        return result;
      },
    };
  },

  body(body, collector) {
    collector.addUsage(openaiUsage(asObject(body.usage)));
    collector.addTimings(body.timings);
    const [first] = objects(body.choices);
    collector.addOutput(asString(first?.text));
    collector.finishReason = asString(first?.finish_reason) ?? null;
  },
};
