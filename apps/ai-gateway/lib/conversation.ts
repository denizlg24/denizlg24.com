import type { ChatMessage } from "@repo/llm-core/contract";
import type { JsonValue } from "@repo/llm-core/schema";
import { fillVariables } from "./template";

export type Role = "system" | "user" | "assistant" | "tool";

export type Part =
  | { kind: "text"; text: string }
  | { kind: "reasoning"; text: string }
  | { kind: "tool_call"; id: string | null; name: string; arguments: string }
  | {
      kind: "tool_result";
      id: string | null;
      name: string | null;
      text: string;
    }
  | { kind: "attachment"; label: string }
  | { kind: "other"; label: string; json: string };

export interface Message {
  role: Role;
  parts: Part[];
}

type JsonObject = { [key: string]: JsonValue };

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: JsonValue | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function list(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : [];
}

/** Arguments arrive as a JSON string or an object; both read as indented JSON. */
export function prettyArguments(value: JsonValue | undefined): string {
  if (typeof value !== "string") return JSON.stringify(value ?? {}, null, 2);
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

function roleOf(value: JsonValue | undefined): Role {
  switch (value) {
    case "system":
    case "developer":
      return "system";
    case "assistant":
      return "assistant";
    case "tool":
    case "function":
      return "tool";
    default:
      return "user";
  }
}

/** A name for an image or file, never its URL as something to load. */
function attachment(part: JsonObject): Part | null {
  const type = text(part.type) ?? "";
  if (!/image|audio|file|document|video/.test(type)) return null;
  const nested = [
    part.image_url,
    part.source,
    part.file,
    part.input_audio,
  ].find(isObject);
  const url =
    text(part.image_url) ?? text(nested?.url) ?? text(part.file_url) ?? "";
  const inline =
    text(nested?.data) ??
    text(part.file_data) ??
    (url.startsWith("data:") ? url : null);
  const name =
    text(part.filename) ??
    text(nested?.filename) ??
    text(nested?.media_type) ??
    (url.startsWith("data:") ? url.slice(5, url.indexOf(";")) : url);
  const size = inline
    ? `${Math.max(1, Math.round((inline.length * 3) / 4 / 1024))} KB`
    : null;
  return {
    kind: "attachment",
    label: [type.replace(/^input_|_url$/g, ""), name, size]
      .filter(Boolean)
      .join(" · "),
  };
}

function flatten(value: JsonValue | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value))
    return value
      .map((entry) =>
        isObject(entry)
          ? (text(entry.text) ??
            (attachment(entry)
              ? `[${text(entry.type)}]`
              : JSON.stringify(entry)))
          : flatten(entry),
      )
      .join("\n");
  if (value === null || value === undefined) return "";
  return JSON.stringify(value, null, 2);
}

function contentParts(value: JsonValue | undefined): Part[] {
  if (typeof value === "string")
    return value === "" ? [] : [{ kind: "text", text: value }];
  return list(value).map((entry): Part => {
    if (typeof entry === "string") return { kind: "text", text: entry };
    if (!isObject(entry))
      return { kind: "other", label: "value", json: JSON.stringify(entry) };
    const type = text(entry.type) ?? "";
    switch (type) {
      case "text":
      case "input_text":
      case "output_text":
      case "summary_text":
      case "reasoning_text":
        return { kind: "text", text: text(entry.text) ?? "" };
      case "refusal":
        return { kind: "text", text: text(entry.refusal) ?? "" };
      case "thinking":
        return { kind: "reasoning", text: text(entry.thinking) ?? "" };
      case "redacted_thinking":
        return { kind: "reasoning", text: "[redacted]" };
      case "tool_use":
      case "server_tool_use":
        return {
          kind: "tool_call",
          id: text(entry.id),
          name: text(entry.name) ?? "tool",
          arguments: prettyArguments(entry.input),
        };
      case "tool_result":
        return {
          kind: "tool_result",
          id: text(entry.tool_use_id),
          name: null,
          text: flatten(entry.content),
        };
      default:
        return (
          attachment(entry) ?? {
            kind: "other",
            label: type || "part",
            json: JSON.stringify(entry, null, 2),
          }
        );
    }
  });
}

function chatMessage(message: JsonObject): Message {
  const role = roleOf(message.role);
  if (role === "tool")
    return {
      role,
      parts: [
        {
          kind: "tool_result",
          id: text(message.tool_call_id),
          name: text(message.name),
          text: flatten(message.content),
        },
      ],
    };
  const reasoning = text(message.reasoning_content) ?? text(message.reasoning);
  const calls = list(message.tool_calls)
    .filter(isObject)
    .map((call): Part => {
      const fn = isObject(call.function) ? call.function : call;
      return {
        kind: "tool_call",
        id: text(call.id),
        name: text(fn.name) ?? "tool",
        arguments: prettyArguments(fn.arguments),
      };
    });
  return {
    role,
    parts: [
      ...(reasoning ? [{ kind: "reasoning" as const, text: reasoning }] : []),
      ...contentParts(message.content),
      ...calls,
    ],
  };
}

/** Anthropic carries tool results inside user turns; they read as tool turns. */
function anthropicMessage(message: JsonObject): Message[] {
  const parts = contentParts(message.content);
  const results = parts.filter((part) => part.kind === "tool_result");
  const rest = parts.filter((part) => part.kind !== "tool_result");
  return [
    ...(results.length > 0 ? [{ role: "tool" as const, parts: results }] : []),
    ...(rest.length > 0 ? [{ role: roleOf(message.role), parts: rest }] : []),
  ];
}

function responsesItem(item: JsonObject): Message {
  const type = text(item.type) ?? "message";
  if (type === "message")
    return { role: roleOf(item.role), parts: contentParts(item.content) };
  if (type === "reasoning") {
    const parts = [
      ...contentParts(item.summary),
      ...contentParts(item.content),
    ].map(
      (part): Part =>
        part.kind === "text" ? { kind: "reasoning", text: part.text } : part,
    );
    return {
      role: "assistant",
      parts:
        parts.length > 0 ? parts : [{ kind: "reasoning", text: "[encrypted]" }],
    };
  }
  if (type.endsWith("_call_output"))
    return {
      role: "tool",
      parts: [
        {
          kind: "tool_result",
          id: text(item.call_id),
          name: null,
          text: flatten(item.output),
        },
      ],
    };
  if (type.endsWith("_call"))
    return {
      role: "assistant",
      parts: [
        {
          kind: "tool_call",
          id: text(item.call_id) ?? text(item.id),
          name: text(item.name) ?? type,
          arguments: prettyArguments(
            item.arguments ?? item.input ?? item.action ?? {},
          ),
        },
      ],
    };
  return {
    role: "assistant",
    parts: [
      { kind: "other", label: type, json: JSON.stringify(item, null, 2) },
    ],
  };
}

/** Neighbouring turns of one role are one turn (Responses items, mostly). */
function merged(messages: Message[]): Message[] {
  const result: Message[] = [];
  for (const message of messages) {
    if (message.parts.length === 0) continue;
    const last = result.at(-1);
    if (last && last.role === message.role && message.role !== "user")
      last.parts.push(...message.parts);
    else result.push({ role: message.role, parts: [...message.parts] });
  }
  return result;
}

/** Variables of a request that names a saved prompt; anything but text is left out. */
function promptVariables(reference: JsonObject): Record<string, string> {
  return Object.fromEntries(
    Object.entries(
      isObject(reference.variables) ? reference.variables : {},
    ).flatMap(([name, value]) =>
      typeof value === "string" ? [[name, value]] : [],
    ),
  );
}

/**
 * A request with its saved prompt written out: that version's turns, filled in,
 * before the request's own. Without the version it comes back as it was.
 */
export function withPrompt(
  request: JsonValue,
  saved: {
    messages: readonly ChatMessage[];
    /** For a request that carries none of its own, such as an eval's. */
    variables?: Record<string, string> | null;
  } | null,
): JsonValue {
  if (!saved || !isObject(request)) return request;
  const { prompt, ...rest } = request;
  if (!isObject(prompt) && !Array.isArray(request.messages)) return request;
  const own = isObject(prompt) ? promptVariables(prompt) : {};
  const values = Object.keys(own).length > 0 ? own : (saved.variables ?? {});
  return {
    ...rest,
    messages: [
      ...fillVariables(saved.messages, values).map(({ role, content }) => ({
        role,
        content,
      })),
      ...list(request.messages),
    ],
  };
}

/** What went in, whichever of the four dialects it was written in. */
export function requestMessages(request: JsonValue): Message[] {
  if (!isObject(request)) return [];
  if (typeof request.prompt === "string" || Array.isArray(request.prompt))
    return [
      {
        role: "user",
        parts: [{ kind: "text", text: flatten(request.prompt) }],
      },
    ];
  // Its version is gone, so all that is left of it is the reference.
  if (isObject(request.prompt))
    return [
      {
        role: "system",
        parts: [
          {
            kind: "other",
            label: ["prompt", text(request.prompt.name), request.prompt.version]
              .filter(Boolean)
              .join(" "),
            json: JSON.stringify(request.prompt.variables ?? {}, null, 2),
          },
        ],
      },
      ...merged(list(request.messages).filter(isObject).map(chatMessage)),
    ];
  if (request.input !== undefined) {
    const instructions = text(request.instructions);
    const items =
      typeof request.input === "string"
        ? [
            {
              role: "user" as const,
              parts: [{ kind: "text" as const, text: request.input }],
            },
          ]
        : list(request.input).filter(isObject).map(responsesItem);
    return merged([
      ...(instructions
        ? [
            {
              role: "system" as const,
              parts: [{ kind: "text" as const, text: instructions }],
            },
          ]
        : []),
      ...items,
    ]);
  }
  const messages = list(request.messages).filter(isObject);
  const system = request.system;
  const anthropic =
    system !== undefined ||
    messages.some((message) =>
      list(message.content).some(
        (part) =>
          isObject(part) &&
          (part.type === "tool_result" || part.type === "tool_use"),
      ),
    );
  if (!anthropic) return merged(messages.map(chatMessage));
  return merged([
    { role: "system", parts: contentParts(system) },
    ...messages.flatMap(anthropicMessage),
  ]);
}

/** What came out, from the assembled columns, so every dialect reads the same. */
export function outputMessage(payload: {
  outputText: string;
  reasoningText: string;
  toolCalls: { id: string | null; name: string; arguments: string }[];
}): Message | null {
  const parts: Part[] = [];
  if (payload.reasoningText)
    parts.push({ kind: "reasoning", text: payload.reasoningText });
  if (payload.outputText)
    parts.push({ kind: "text", text: payload.outputText });
  for (const call of payload.toolCalls)
    parts.push({
      kind: "tool_call",
      id: call.id,
      name: call.name,
      arguments: prettyArguments(call.arguments),
    });
  return parts.length > 0 ? { role: "assistant", parts } : null;
}

/** The plain-text turns, for a dataset item or the playground. */
export function chatMessages(messages: readonly Message[]): ChatMessage[] {
  return messages.flatMap((message): ChatMessage[] => {
    if (message.role === "tool") return [];
    const content = message.parts
      .flatMap((part) => (part.kind === "text" ? [part.text] : []))
      .join("\n\n");
    return content ? [{ role: message.role, content }] : [];
  });
}

export interface ClippedConversation {
  messages: Message[];
  /** Turns left out between the first and the last ones. */
  hidden: number;
  /** Some text was cut short. */
  clipped: boolean;
}

const TAIL = 12;
const PART_LIMIT = 6_000;

/** What the page ships: an agent's request can be megabytes of history. */
export function clipConversation(
  messages: readonly Message[],
): ClippedConversation {
  const head = Math.min(1, messages.length);
  const hidden = Math.max(0, messages.length - head - TAIL);
  let clipped = false;
  const cut = (value: string) => {
    if (value.length <= PART_LIMIT) return value;
    clipped = true;
    return `${value.slice(0, PART_LIMIT)}…`;
  };
  const kept = [
    ...messages.slice(0, head),
    ...messages.slice(head + hidden),
  ].map((message) => ({
    role: message.role,
    parts: message.parts.map((part): Part => {
      switch (part.kind) {
        case "text":
        case "reasoning":
        case "tool_result":
          return { ...part, text: cut(part.text) };
        case "tool_call":
          return { ...part, arguments: cut(part.arguments) };
        case "other":
          return { ...part, json: cut(part.json) };
        case "attachment":
          return part;
      }
    }),
  }));
  return { messages: kept, hidden, clipped };
}
