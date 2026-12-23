import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "@repo/llm-core/contract";
import type { JsonValue } from "@repo/llm-core/schema";
import {
  chatMessages,
  clipConversation,
  type Message,
  outputMessage,
  type Part,
  prettyArguments,
  requestMessages,
  withPrompt,
} from "./conversation";

type PartOf<K extends Part["kind"]> = Extract<Part, { kind: K }>;

const text = (role: Message["role"], value: string): Message => ({
  role,
  parts: [{ kind: "text", text: value }],
});
const partsOf = (messages: readonly Message[]) =>
  messages.flatMap((message) => message.parts);
const calls = (messages: readonly Message[]) =>
  partsOf(messages).filter(
    (part): part is PartOf<"tool_call"> => part.kind === "tool_call",
  );
const toolResults = (messages: readonly Message[]) =>
  partsOf(messages).filter(
    (part): part is PartOf<"tool_result"> => part.kind === "tool_result",
  );

describe("a chat request", () => {
  test("reads string contents", () => {
    expect(
      requestMessages({
        model: "qwen",
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "Hi" },
          { role: "assistant", content: "Hello" },
        ],
      }),
    ).toEqual([
      text("system", "Be brief."),
      text("user", "Hi"),
      text("assistant", "Hello"),
    ]);
  });

  test("reads text parts and shows an image as an attachment", () => {
    const [message] = requestMessages({
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image_url", image_url: { url: "https://x.test/a.png" } },
          ],
        },
      ],
    });
    expect(message?.role).toBe("user");
    expect(message?.parts.map((part) => part.kind)).toEqual([
      "text",
      "attachment",
    ]);
    expect(message?.parts[0]).toEqual({ kind: "text", text: "What is this?" });
  });

  test("reads tool calls and their results", () => {
    const messages = requestMessages({
      messages: [
        { role: "user", content: "Weather?" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "weather", arguments: '{"city":"Porto"}' },
            },
            {
              id: "call_2",
              type: "function",
              function: { name: "time", arguments: "{}" },
            },
          ],
        },
        { role: "tool", tool_call_id: "call_1", content: "18 degrees" },
      ],
    });
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "tool",
    ]);
    const [first, second] = calls(messages);
    expect(first).toMatchObject({ id: "call_1", name: "weather" });
    expect(JSON.parse(first?.arguments ?? "")).toEqual({ city: "Porto" });
    expect(second).toMatchObject({ id: "call_2", name: "time" });
    expect(toolResults(messages)).toHaveLength(1);
    expect(toolResults(messages)[0]).toMatchObject({
      id: "call_1",
      text: "18 degrees",
    });
  });
});

describe("a Responses request", () => {
  test("reads a string input after the instructions", () => {
    expect(requestMessages({ instructions: "Be brief.", input: "Hi" })).toEqual(
      [text("system", "Be brief."), text("user", "Hi")],
    );
  });

  test("reads a string input alone", () => {
    expect(requestMessages({ input: "Hi" })).toEqual([text("user", "Hi")]);
  });

  test("reads message items, with or without a type", () => {
    expect(
      requestMessages({
        input: [
          { role: "user", content: "One" },
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Two" }],
          },
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Three" }],
          },
        ],
      }),
    ).toEqual([
      text("user", "One"),
      text("assistant", "Two"),
      text("user", "Three"),
    ]);
  });

  test("ties a function call to its output by the call id", () => {
    const messages = requestMessages({
      input: [
        { role: "user", content: "Weather?" },
        {
          type: "function_call",
          id: "fc_9",
          call_id: "call_1",
          name: "weather",
          arguments: '{"city":"Porto"}',
        },
        { type: "function_call_output", call_id: "call_1", output: "18" },
      ],
    });
    const [call] = calls(messages);
    expect(call).toMatchObject({ id: "call_1", name: "weather" });
    expect(JSON.parse(call?.arguments ?? "")).toEqual({ city: "Porto" });
    expect(toolResults(messages)[0]).toMatchObject({
      id: "call_1",
      text: "18",
    });
  });
});

describe("an Anthropic request", () => {
  test("puts a string system prompt first", () => {
    expect(
      requestMessages({
        system: "Be brief.",
        messages: [{ role: "user", content: "Hi" }],
      }),
    ).toEqual([text("system", "Be brief."), text("user", "Hi")]);
  });

  test("reads every system block", () => {
    const [system, user] = requestMessages({
      system: [
        { type: "text", text: "One.", cache_control: { type: "ephemeral" } },
        { type: "text", text: "Two." },
      ],
      messages: [{ role: "user", content: [{ type: "text", text: "Hi" }] }],
    });
    expect(system?.role).toBe("system");
    expect(JSON.stringify(system)).toContain("One.");
    expect(JSON.stringify(system)).toContain("Two.");
    expect(user).toEqual(text("user", "Hi"));
  });

  test("reads thinking, tool_use and tool_result blocks", () => {
    const messages = requestMessages({
      messages: [
        { role: "user", content: "Weather?" },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Look it up.", signature: "s" },
            { type: "text", text: "Checking." },
            {
              type: "tool_use",
              id: "toolu_1",
              name: "weather",
              input: { city: "Porto", days: [1, 2] },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", content: "18" },
            {
              type: "tool_result",
              tool_use_id: "toolu_2",
              content: [{ type: "text", text: "sunny" }],
            },
            { type: "text", text: "Go on." },
          ],
        },
      ],
    });
    expect(partsOf(messages)).toContainEqual({
      kind: "reasoning",
      text: "Look it up.",
    });
    expect(partsOf(messages)).toContainEqual({
      kind: "text",
      text: "Checking.",
    });
    const [call] = calls(messages);
    expect(call).toMatchObject({ id: "toolu_1", name: "weather" });
    expect(JSON.parse(call?.arguments ?? "")).toEqual({
      city: "Porto",
      days: [1, 2],
    });
    expect(toolResults(messages)).toEqual([
      expect.objectContaining({ id: "toolu_1", text: "18" }),
      expect.objectContaining({ id: "toolu_2", text: "sunny" }),
    ]);
    expect(partsOf(messages)).toContainEqual({ kind: "text", text: "Go on." });
  });
});

test("a completions request reads as one user turn", () => {
  expect(requestMessages({ model: "qwen", prompt: "Once upon" })).toEqual([
    text("user", "Once upon"),
  ]);
});

describe("a saved prompt", () => {
  const own: ChatMessage = { role: "user", content: "Where is my order?" };
  const saved: ChatMessage[] = [
    { role: "system", content: "You help {{customer}}." },
    { role: "assistant", content: "Hello {{customer}}!" },
  ];
  const request: JsonValue = {
    model: "qwen",
    prompt: { name: "support", version: 3, variables: { customer: "Ada" } },
    messages: [{ role: own.role, content: own.content }],
  };

  test("goes filled in before the request's own messages", () => {
    expect(requestMessages(withPrompt(request, { messages: saved }))).toEqual([
      text("system", "You help Ada."),
      text("assistant", "Hello Ada!"),
      text("user", "Where is my order?"),
    ]);
  });

  test("is all there is for a request without messages", () => {
    const bare: JsonValue = {
      prompt: { name: "support", version: 3, variables: { customer: "Ada" } },
    };
    expect(requestMessages(withPrompt(bare, { messages: saved }))).toEqual([
      text("system", "You help Ada."),
      text("assistant", "Hello Ada!"),
    ]);
  });

  test("takes the variables given beside it when the request has none", () => {
    const bare: JsonValue = { prompt: { name: "support", version: 3 } };
    expect(
      requestMessages(
        withPrompt(bare, { messages: saved, variables: { customer: "Bob" } }),
      )[0],
    ).toEqual(text("system", "You help Bob."));
  });

  test("fills an eval's request, which has no prompt field", () => {
    const messages = [{ role: own.role, content: own.content }];
    expect(
      requestMessages(
        withPrompt(
          { messages },
          { messages: saved, variables: { customer: "Bob" } },
        ),
      ),
    ).toEqual([
      text("system", "You help Bob."),
      text("assistant", "Hello Bob!"),
      text("user", "Where is my order?"),
    ]);
  });

  test("prefers the request's own variables", () => {
    const given = { messages: saved, variables: { customer: "Bob" } };
    expect(requestMessages(withPrompt(request, given))[0]).toEqual(
      text("system", "You help Ada."),
    );
  });

  test("keeps the rest of the request", () => {
    expect(withPrompt(request, { messages: saved })).toMatchObject({
      model: "qwen",
    });
  });

  test("changes neither the request nor the version", () => {
    const requestBefore = structuredClone(request);
    const savedBefore = structuredClone(saved);
    withPrompt(request, { messages: saved });
    expect(request).toEqual(requestBefore);
    expect(saved).toEqual(savedBefore);
  });

  test("leaves the request unchanged without a saved version", () => {
    expect(withPrompt(request, null)).toEqual(request);
    expect(withPrompt(null, null)).toBeNull();
  });

  test("still shows as a reference when its version is gone", () => {
    const messages = requestMessages(withPrompt(request, null));
    const shown = JSON.stringify(messages);
    expect(shown).toContain("support");
    expect(shown).toContain("3");
    expect(messages.at(-1)).toEqual(text("user", "Where is my order?"));
  });

  test("shows as a reference without messages of the request's own", () => {
    const messages = requestMessages({ prompt: { name: "support" } });
    expect(JSON.stringify(messages)).toContain("support");
  });
});

describe("a malformed request", () => {
  const ROLES = ["system", "user", "assistant", "tool"];
  const BODIES: JsonValue[] = [
    null,
    true,
    0,
    "",
    "text",
    [],
    [null, 1, "x"],
    {},
    { truncated: true, bytes: 5_000_000 },
    { messages: null },
    { messages: "hi" },
    { messages: {} },
    { messages: [null, 1, "x", [], {}] },
    { messages: [{ role: "user" }, { content: "no role" }] },
    { messages: [{ role: 7, content: 7 }] },
    { messages: [{ role: "martian", content: "hi" }] },
    { messages: [{ role: "user", content: [null, 1, "x", {}, []] }] },
    { messages: [{ role: "user", content: [{ type: "text" }] }] },
    { messages: [{ role: "user", content: [{ type: "text", text: 5 }] }] },
    { messages: [{ role: "assistant", tool_calls: "x" }] },
    { messages: [{ role: "assistant", tool_calls: [null, {}, 3] }] },
    {
      messages: [
        {
          role: "assistant",
          tool_calls: [{ id: 1, function: { name: null, arguments: "{bad" } }],
        },
      ],
    },
    { messages: [{ role: "assistant", tool_calls: [{ function: null }] }] },
    { messages: [{ role: "tool", content: null, tool_call_id: 4 }] },
    { messages: [{ role: "user", content: [{ type: "tool_result" }] }] },
    { messages: [{ role: "assistant", content: [{ type: "tool_use" }] }] },
    { system: 5, messages: [] },
    { system: [null, {}, 3], messages: [{ role: "user", content: "hi" }] },
    { input: null },
    { input: 5 },
    { input: [null, 1, "x", {}] },
    { input: [{ type: "function_call" }, { type: "function_call_output" }] },
    { input: [{ type: "reasoning" }, { type: "item_reference", id: "x" }] },
    { instructions: { a: 1 }, input: "hi" },
    { prompt: null },
    { prompt: 5 },
    { prompt: [] },
    { prompt: [1, 2, 3] },
    { prompt: {} },
    { prompt: { name: null, version: "x", variables: [] } },
    { prompt: { name: "a", version: 1, variables: { b: 5 } }, messages: 3 },
    { prompt: { id: "pmpt_1" }, input: "hi" },
  ];

  test.each(BODIES.map((body) => [JSON.stringify(body), body] as const))(
    "never throws and stays well formed: %s",
    (_, body) => {
      const messages = requestMessages(body);
      expect(Array.isArray(messages)).toBe(true);
      for (const message of messages) {
        expect(ROLES).toContain(message.role);
        for (const part of message.parts) {
          if ("text" in part) expect(typeof part.text).toBe("string");
          if ("label" in part) expect(typeof part.label).toBe("string");
          if (part.kind === "tool_call") {
            expect(typeof part.name).toBe("string");
            expect(typeof part.arguments).toBe("string");
          }
        }
      }
    },
  );

  test.each(BODIES.map((body) => [JSON.stringify(body), body] as const))(
    "never throws with a saved prompt either: %s",
    (_, body) => {
      expect(() =>
        requestMessages(
          withPrompt(body, { messages: [{ role: "user", content: "{{a}}" }] }),
        ),
      ).not.toThrow();
    },
  );

  test("keeps the good messages beside a bad one", () => {
    expect(
      requestMessages({ messages: [null, { role: "user", content: "hi" }] }),
    ).toContainEqual(text("user", "hi"));
  });
});

describe("tool arguments", () => {
  test("read the same from a string and an object", () => {
    const value = { city: "Porto", days: [1, 2] };
    const pretty = prettyArguments(value);
    expect(prettyArguments(JSON.stringify(value))).toBe(pretty);
    expect(JSON.parse(pretty)).toEqual(value);
    expect(pretty).toContain("\n");
  });

  test("keep text that is not JSON as it was", () => {
    expect(prettyArguments('{"city": "Por')).toBe('{"city": "Por');
  });

  test("are text even when absent", () => {
    expect(typeof prettyArguments(undefined)).toBe("string");
  });
});

describe("the output message", () => {
  test("is null when nothing came out", () => {
    expect(
      outputMessage({ outputText: "", reasoningText: "", toolCalls: [] }),
    ).toBeNull();
  });

  test("holds the reasoning, the text and the calls", () => {
    const message = outputMessage({
      outputText: "Done",
      reasoningText: "Hmm",
      toolCalls: [{ id: "c1", name: "weather", arguments: '{"a":1}' }],
    });
    expect(message?.role).toBe("assistant");
    expect(message?.parts).toHaveLength(3);
    expect(message?.parts).toContainEqual({ kind: "reasoning", text: "Hmm" });
    expect(message?.parts).toContainEqual({ kind: "text", text: "Done" });
    const [call] = message ? calls([message]) : [];
    expect(call).toMatchObject({ id: "c1", name: "weather" });
    expect(JSON.parse(call?.arguments ?? "")).toEqual({ a: 1 });
  });

  test("holds a call alone", () => {
    const message = outputMessage({
      outputText: "",
      reasoningText: "",
      toolCalls: [{ id: null, name: "now", arguments: "" }],
    });
    expect(message?.parts.map((part) => part.kind)).toEqual(["tool_call"]);
  });
});

test("the plain-text turns leave tool results out", () => {
  expect(
    chatMessages([
      text("system", "Be brief."),
      text("user", "Hi"),
      {
        role: "tool",
        parts: [{ kind: "tool_result", id: "c", name: null, text: "18" }],
      },
      text("assistant", "Hello"),
    ]),
  ).toEqual([
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hi" },
    { role: "assistant", content: "Hello" },
  ]);
});

describe("clipping a conversation", () => {
  test("leaves a short one whole", () => {
    const messages = [text("user", "Hi"), text("assistant", "Hello")];
    expect(clipConversation(messages)).toEqual({
      messages,
      hidden: 0,
      clipped: false,
    });
    expect(clipConversation([])).toEqual({
      messages: [],
      hidden: 0,
      clipped: false,
    });
  });

  test("leaves out the middle of a long one and counts it", () => {
    const messages = Array.from({ length: 5000 }, (_, n) =>
      text(n % 2 ? "assistant" : "user", `turn ${n}`),
    );
    const clipped = clipConversation(messages);
    expect(clipped.hidden).toBeGreaterThan(0);
    expect(clipped.messages.length + clipped.hidden).toBe(5000);
    expect(clipped.messages.at(-1)).toEqual(text("assistant", "turn 4999"));
  });

  test.each(["system", "user"] as const)(
    "keeps the first turn of a long one that opens with %s",
    (role) => {
      const opening = text(role, "opening");
      const rest = Array.from({ length: 200 }, (_, n) =>
        text(n % 2 ? "user" : "assistant", `turn ${n}`),
      );
      const { messages } = clipConversation([opening, ...rest]);
      expect(messages[0]).toEqual(opening);
    },
  );

  test("cuts a huge text and says so, without touching the original", () => {
    const huge = text("user", "x".repeat(5_000_000));
    const clipped = clipConversation([huge]);
    expect(clipped.clipped).toBe(true);
    expect(clipped.hidden).toBe(0);
    expect(JSON.stringify(clipped.messages).length).toBeLessThan(1_000_000);
    expect(huge).toEqual(text("user", "x".repeat(5_000_000)));
  });
});
