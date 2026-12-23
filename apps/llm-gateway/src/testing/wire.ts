import {
  type EngineCall,
  json,
  type Reply,
  type Step,
  send,
  sse,
} from "./engine";
import type { JsonObject, JsonValue } from "./json";

export const TIMINGS = {
  cache_n: 4,
  prompt_n: 20,
  prompt_ms: 665,
  predicted_n: 7,
  predicted_ms: 420.3,
  draft_n: 6,
  draft_n_accepted: 3,
};
/** What a default reply costs: 24 prompt (4 cached) + 7 completion. */
export const PROMPT_TOKENS = 24;
export const CACHED_TOKENS = 4;
export const COMPLETION_TOKENS = 7;
export const TOTAL_TOKENS = 31;

export interface ToolCall {
  id: string;
  name: string;
  /** Pieces of the JSON arguments, one per chunk. */
  arguments: string[];
}
export interface Answer {
  content?: string[];
  reasoning?: string[];
  tools?: ToolCall[];
  /** Null leaves the engine's `timings` out. */
  timings?: typeof TIMINGS | null;
}

const event = (data: JsonObject) => `data: ${JSON.stringify(data)}\n\n`;
const named = (data: JsonObject & { type: string }) =>
  `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;

const timingsOf = (a: Answer): JsonObject =>
  a.timings === null ? {} : { timings: { ...(a.timings ?? TIMINGS) } };
const contentOf = (a: Answer) => a.content ?? ["Hello", " world"];
const joined = (parts: string[] | undefined) => (parts ?? []).join("");
const modelOf = (call: EngineCall): JsonValue => call.body.model ?? null;

const CHAT_USAGE = {
  completion_tokens: COMPLETION_TOKENS,
  prompt_tokens: PROMPT_TOKENS,
  total_tokens: TOTAL_TOKENS,
  prompt_tokens_details: { cached_tokens: CACHED_TOKENS },
};
const RESPONSES_USAGE = {
  input_tokens: PROMPT_TOKENS,
  output_tokens: COMPLETION_TOKENS,
  total_tokens: TOTAL_TOKENS,
  input_tokens_details: { cached_tokens: CACHED_TOKENS },
};

function chatEvents(call: EngineCall, a: Answer): string[] {
  const chunk = (choices: JsonValue[], extra: JsonObject = {}) =>
    event({
      choices,
      created: 1_790_000_000,
      id: "chatcmpl-fake",
      model: modelOf(call),
      system_fingerprint: "b1-fake",
      object: "chat.completion.chunk",
      ...extra,
    });
  const delta = (d: JsonObject) =>
    chunk([{ finish_reason: null, index: 0, delta: d }]);
  const events = [delta({ role: "assistant", content: null })];
  for (const text of a.reasoning ?? []) {
    events.push(delta({ reasoning_content: text }));
  }
  for (const text of contentOf(a)) events.push(delta({ content: text }));
  for (const [index, tool] of (a.tools ?? []).entries()) {
    events.push(
      delta({
        tool_calls: [
          {
            index,
            id: tool.id,
            type: "function",
            function: { name: tool.name, arguments: "" },
          },
        ],
      }),
    );
    for (const piece of tool.arguments) {
      events.push(
        delta({ tool_calls: [{ index, function: { arguments: piece } }] }),
      );
    }
  }
  const asked = call.body.stream_options;
  const wantsUsage =
    typeof asked === "object" &&
    asked !== null &&
    !Array.isArray(asked) &&
    asked.include_usage === true;
  events.push(
    chunk(
      [{ finish_reason: a.tools ? "tool_calls" : "stop", index: 0, delta: {} }],
      wantsUsage ? {} : timingsOf(a),
    ),
  );
  if (wantsUsage) {
    events.push(chunk([], { usage: CHAT_USAGE, ...timingsOf(a) }));
  }
  events.push("data: [DONE]\n\n");
  return events;
}

function chatBody(call: EngineCall, a: Answer): JsonObject {
  const message: JsonObject = {
    role: "assistant",
    content: joined(contentOf(a)),
  };
  if (a.reasoning) message.reasoning_content = joined(a.reasoning);
  if (a.tools) {
    message.tool_calls = a.tools.map((tool) => ({
      id: tool.id,
      type: "function",
      function: { name: tool.name, arguments: joined(tool.arguments) },
    }));
  }
  return {
    choices: [
      { finish_reason: a.tools ? "tool_calls" : "stop", index: 0, message },
    ],
    created: 1_790_000_000,
    id: "chatcmpl-fake",
    model: modelOf(call),
    object: "chat.completion",
    usage: CHAT_USAGE,
    ...timingsOf(a),
  };
}

function completionEvents(call: EngineCall, a: Answer): string[] {
  const chunk = (text: string, finish: string | null, extra: JsonObject = {}) =>
    event({
      choices: [{ text, index: 0, logprobs: null, finish_reason: finish }],
      created: 1_790_000_000,
      model: modelOf(call),
      object: "text_completion",
      id: "cmpl-fake",
      ...extra,
    });
  return [
    ...contentOf(a).map((text) => chunk(text, null)),
    chunk("", "stop", { usage: CHAT_USAGE, ...timingsOf(a) }),
    "data: [DONE]\n\n",
  ];
}

function completionBody(call: EngineCall, a: Answer): JsonObject {
  return {
    choices: [
      {
        text: joined(contentOf(a)),
        index: 0,
        logprobs: null,
        finish_reason: "stop",
      },
    ],
    created: 1_790_000_000,
    model: modelOf(call),
    object: "text_completion",
    id: "cmpl-fake",
    usage: CHAT_USAGE,
    ...timingsOf(a),
  };
}

function responsesOutput(a: Answer): JsonObject[] {
  const output: JsonObject[] = [];
  if (a.reasoning) {
    output.push({
      type: "reasoning",
      id: "rs_1",
      summary: [],
      content: [{ type: "reasoning_text", text: joined(a.reasoning) }],
      status: "completed",
    });
  }
  output.push({
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    content: [
      { type: "output_text", text: joined(contentOf(a)), annotations: [] },
    ],
  });
  for (const tool of a.tools ?? []) {
    output.push({
      type: "function_call",
      id: `fc_${tool.id}`,
      call_id: tool.id,
      name: tool.name,
      arguments: joined(tool.arguments),
      status: "completed",
    });
  }
  return output;
}

function responsesEvents(call: EngineCall, a: Answer): string[] {
  const response = (status: string, extra: JsonObject = {}): JsonObject => ({
    id: "resp_fake",
    object: "response",
    created_at: 1_790_000_000,
    status,
    model: modelOf(call),
    output: [],
    ...extra,
  });
  const events = [
    named({ type: "response.created", response: response("in_progress") }),
    named({ type: "response.in_progress", response: response("in_progress") }),
  ];
  for (const [index, item] of responsesOutput(a).entries()) {
    const id = item.id ?? null;
    const start: JsonObject =
      item.type === "function_call"
        ? { ...item, arguments: "", status: "in_progress" }
        : { ...item, content: [], status: "in_progress" };
    events.push(
      named({
        type: "response.output_item.added",
        output_index: index,
        item: start,
      }),
    );
    const deltas = (type: string, pieces: string[]) => {
      for (const delta of pieces) {
        events.push(
          named({
            type,
            item_id: id,
            output_index: index,
            content_index: 0,
            delta,
          }),
        );
      }
    };
    if (item.type === "reasoning") {
      deltas("response.reasoning_text.delta", a.reasoning ?? []);
    } else if (item.type === "message") {
      events.push(
        named({
          type: "response.content_part.added",
          item_id: id,
          output_index: index,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        }),
      );
      deltas("response.output_text.delta", contentOf(a));
      events.push(
        named({
          type: "response.output_text.done",
          item_id: id,
          output_index: index,
          content_index: 0,
          text: joined(contentOf(a)),
        }),
      );
    } else {
      const tool = (a.tools ?? []).find((t) => t.id === item.call_id);
      deltas("response.function_call_arguments.delta", tool?.arguments ?? []);
      events.push(
        named({
          type: "response.function_call_arguments.done",
          item_id: id,
          output_index: index,
          arguments: joined(tool?.arguments),
        }),
      );
    }
    events.push(
      named({ type: "response.output_item.done", output_index: index, item }),
    );
  }
  events.push(
    named({
      type: "response.completed",
      response: response("completed", {
        output: responsesOutput(a),
        usage: RESPONSES_USAGE,
      }),
      ...timingsOf(a),
    }),
  );
  return events;
}

function responsesBody(call: EngineCall, a: Answer): JsonObject {
  return {
    id: "resp_fake",
    object: "response",
    created_at: 1_790_000_000,
    status: "completed",
    model: modelOf(call),
    output: responsesOutput(a),
    usage: RESPONSES_USAGE,
    ...timingsOf(a),
  };
}

const messagesUsage = (output: number): JsonObject => ({
  input_tokens: PROMPT_TOKENS - CACHED_TOKENS,
  cache_read_input_tokens: CACHED_TOKENS,
  output_tokens: output,
});

function messagesEvents(call: EngineCall, a: Answer): string[] {
  const events = [
    named({
      type: "message_start",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        content: [],
        model: modelOf(call),
        stop_reason: null,
        stop_sequence: null,
        usage: messagesUsage(0),
      },
    }),
  ];
  let index = 0;
  const block = (start: JsonObject, deltas: JsonObject[]) => {
    events.push(
      named({ type: "content_block_start", index, content_block: start }),
      ...deltas.map((delta) =>
        named({ type: "content_block_delta", index, delta }),
      ),
      named({ type: "content_block_stop", index }),
    );
    index += 1;
  };
  if (a.reasoning) {
    block(
      { type: "thinking", thinking: "", signature: "" },
      a.reasoning.map((thinking) => ({ type: "thinking_delta", thinking })),
    );
  }
  block(
    { type: "text", text: "" },
    contentOf(a).map((text) => ({ type: "text_delta", text })),
  );
  for (const tool of a.tools ?? []) {
    block(
      { type: "tool_use", id: tool.id, name: tool.name, input: {} },
      tool.arguments.map((partial_json) => ({
        type: "input_json_delta",
        partial_json,
      })),
    );
  }
  events.push(
    named({
      type: "message_delta",
      delta: {
        stop_reason: a.tools ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: COMPLETION_TOKENS },
      ...timingsOf(a),
    }),
    named({ type: "message_stop" }),
  );
  return events;
}

function messagesBody(call: EngineCall, a: Answer): JsonObject {
  const content: JsonObject[] = [];
  if (a.reasoning) {
    content.push({
      type: "thinking",
      thinking: joined(a.reasoning),
      signature: "",
    });
  }
  content.push({ type: "text", text: joined(contentOf(a)) });
  for (const tool of a.tools ?? []) {
    const input: JsonValue = JSON.parse(joined(tool.arguments));
    content.push({ type: "tool_use", id: tool.id, name: tool.name, input });
  }
  return {
    id: "msg_fake",
    type: "message",
    role: "assistant",
    content,
    model: modelOf(call),
    stop_reason: a.tools ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: messagesUsage(COMPLETION_TOKENS),
    ...timingsOf(a),
  };
}

/** The SSE events a streamed answer consists of, one string each. */
export function streamEvents(call: EngineCall, a: Answer = {}): string[] {
  switch (call.path) {
    case "/v1/completions":
      return completionEvents(call, a);
    case "/v1/responses":
      return responsesEvents(call, a);
    case "/v1/messages":
      return messagesEvents(call, a);
    default:
      return chatEvents(call, a);
  }
}

function jsonBody(call: EngineCall, a: Answer): JsonObject {
  switch (call.path) {
    case "/v1/completions":
      return completionBody(call, a);
    case "/v1/responses":
      return responsesBody(call, a);
    case "/v1/messages":
      return messagesBody(call, a);
    default:
      return chatBody(call, a);
  }
}

/** A complete reply in the dialect and mode the request asked for. */
export function answer(call: EngineCall, a: Answer = {}): Reply {
  if (call.path === "/v1/messages/count_tokens") {
    return json({ input_tokens: 42 });
  }
  if (call.body.stream !== true) return json(jsonBody(call, a));
  const steps: Step[] = streamEvents(call, a).map((text) => send(text));
  return sse(steps);
}
