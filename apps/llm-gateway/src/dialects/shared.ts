import {
  asObject,
  asString,
  isObject,
  type JsonObject,
  type JsonValue,
  objects,
} from "../json";
import type { InputText } from "./types";

const MEDIA = new Set([
  "image",
  "image_url",
  "input_image",
  "audio",
  "input_audio",
  "video",
  "video_url",
  "input_video",
]);

const PART_FIELDS = [
  "text",
  "content",
  "output",
  "thinking",
  "refusal",
  "input",
  "arguments",
  "source",
] as const;

function json(value: JsonValue | undefined): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A string, a content part or a list of them; media is not text. */
export function contentText(value: JsonValue | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(contentText).join("");
  if (!isObject(value)) return json(value);
  if (MEDIA.has(asString(value.type) ?? "")) return "";
  // A shape nobody knows is counted whole rather than not at all.
  if (!PART_FIELDS.some((field) => field in value)) return json(value);
  const source = asObject(value.source);
  return (
    contentText(value.text) +
    contentText(value.content) +
    contentText(value.output) +
    contentText(value.thinking) +
    contentText(value.refusal) +
    json(value.input) +
    json(value.arguments) +
    (source?.type === "text" ? json(source.data) : "") +
    contentText(source?.content)
  );
}

function callText(call: JsonValue | undefined): string {
  const fn = asObject(asObject(call)?.function) ?? asObject(call);
  return fn ? json(fn.name) + json(fn.arguments) : "";
}

/** One message or input item. */
export function messageText(message: JsonObject): string {
  return (
    contentText(message.content) +
    contentText(message.reasoning_content) +
    objects(message.tool_calls).map(callText).join("") +
    callText(message.function_call) +
    (message.arguments === undefined ? "" : callText(message)) +
    contentText(message.output) +
    contentText(message.summary) +
    // A bare part has its text here; a message's sibling `text` is not read.
    ("content" in message ? "" : contentText(message.text))
  );
}

/** Tool definitions and response schemas, which the model reads too. */
function schemaChars(body: JsonObject): number {
  return [
    body.tools,
    body.functions,
    body.response_format,
    body.json_schema,
    body.output_format,
    asObject(body.output_config)?.format,
    asObject(body.text)?.format,
  ].reduce<number>(
    (sum, value) =>
      sum +
      (Array.isArray(value) && value.length === 0 ? 0 : json(value).length),
    0,
  );
}

/** The preview is the newest thing the user said, not the system prompt. */
export function measure(
  body: JsonObject,
  items: { user: boolean; text: string }[],
  tokens = 0,
): InputText {
  const users = items.filter((item) => item.user && item.text);
  return {
    chars:
      items.reduce((sum, item) => sum + item.text.length, 0) +
      schemaChars(body),
    tokens,
    preview: users.at(-1)?.text ?? items.map((item) => item.text).join("\n"),
  };
}

export function estimateTokens(input: InputText): number {
  return Math.ceil(input.chars / 4) + input.tokens;
}
