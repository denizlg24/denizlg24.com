import { describe, expect, test } from "bun:test";
import type { AssistantModelMessage, ModelMessage, ToolModelMessage } from "ai";
import { trimHistory, withTurnState } from "./history";

const big = "x".repeat(5_000);
const small = "y".repeat(100);

type Results = ToolModelMessage["content"];
type Result = Extract<Results[number], { type: "tool-result" }>;

const jsonResult = (id: string, value: string): Result => ({
  type: "tool-result",
  toolCallId: id,
  toolName: "getBars",
  output: { type: "json", value: { payload: value } },
});

const textResult = (id: string, value: string): Result => ({
  type: "tool-result",
  toolCallId: id,
  toolName: "readFiling",
  output: { type: "text", value },
});

function turn(
  index: number,
  content: Result[] = [jsonResult(`call-${index}`, `${index}:${big}`)],
): ModelMessage[] {
  return [
    { role: "user", content: `question ${index}` },
    {
      role: "assistant",
      content: [
        { type: "text", text: `looking ${index}` },
        ...content.map((result) => ({
          type: "tool-call" as const,
          toolCallId: result.toolCallId,
          toolName: result.toolName,
          input: { index },
        })),
      ],
    },
    { role: "tool", content },
    { role: "assistant", content: `answer ${index}` },
  ];
}

const turnLength = 4;

const thread = (turns: number): ModelMessage[] =>
  Array.from({ length: turns }, (_, index) => turn(index + 1)).flat();

const withFirstTurn = (first: ModelMessage[]): ModelMessage[] => [
  ...first,
  ...Array.from({ length: 7 }, (_, index) => turn(index + 2)).flat(),
];

function resultsOf(messages: ModelMessage[]): Result[] {
  return messages.flatMap((message) => {
    if (message.role !== "tool" && message.role !== "assistant") return [];
    if (typeof message.content === "string") return [];
    const found: Result[] = [];
    for (const part of message.content)
      if (part.type === "tool-result") found.push(part);
    return found;
  });
}

const trimmedFlags = (messages: ModelMessage[]) =>
  resultsOf(messages).map((result) => !JSON.stringify(result).includes(big));

const flags = (trimmed: number, whole: number) => [
  ...Array<boolean>(trimmed).fill(true),
  ...Array<boolean>(whole).fill(false),
];

describe("trimHistory", () => {
  test("returns nothing for an empty thread", () => {
    expect(trimHistory([])).toEqual([]);
  });

  test.each([1, 4, 5, 7])("leaves a thread of %d turns whole", (turns) => {
    expect(trimHistory(thread(turns))).toEqual(thread(turns));
  });

  test.each([
    [8, 4],
    [9, 4],
    [11, 4],
    [12, 8],
    [15, 8],
    [16, 12],
  ])("of %d turns, trims the first %d", (turns, trimmed) => {
    const result = trimHistory(thread(turns));
    expect(trimmedFlags(result)).toEqual(flags(trimmed, turns - trimmed));
    expect(result.slice(trimmed * turnLength)).toEqual(
      thread(turns).slice(trimmed * turnLength),
    );
  });

  test("keeps the prefix byte-identical from 8 through 11 turns", () => {
    const prefix = JSON.stringify(trimHistory(thread(8)));
    for (const turns of [9, 10, 11]) {
      const longer = trimHistory(thread(turns)).slice(0, 8 * turnLength);
      expect(JSON.stringify(longer)).toBe(prefix);
    }
  });

  test("keeps the prefix byte-identical while the running turn grows", () => {
    const [question, call] = turn(9);
    if (!question || !call) throw new Error("fixture");
    const started = trimHistory([...thread(8), question]);
    const calling = trimHistory([...thread(8), question, call]);
    expect(JSON.stringify(calling.slice(0, started.length))).toBe(
      JSON.stringify(started),
    );
  });

  test("replaces a large result with a short note", () => {
    const [first] = resultsOf(trimHistory(thread(8)));
    expect(JSON.stringify(first?.output).length).toBeLessThan(1_000);
    expect(JSON.stringify(first?.output).length).toBeGreaterThan(
      JSON.stringify({ type: "json", value: "" }).length,
    );
  });

  test("changes nothing in a message but the output", () => {
    const withoutOutputs = (messages: ModelMessage[]) =>
      messages.map((message) =>
        message.role === "tool"
          ? {
              ...message,
              content: message.content.map((part) =>
                part.type === "tool-result" ? { ...part, output: null } : part,
              ),
            }
          : message,
      );
    const result = trimHistory(thread(12));
    expect(result).toHaveLength(12 * turnLength);
    expect(withoutOutputs(result)).toEqual(withoutOutputs(thread(12)));
  });

  test("keeps JSON results JSON and text results text", () => {
    const first = turn(1, [jsonResult("j", big), textResult("t", big)]);
    const [json, text] = resultsOf(trimHistory(withFirstTurn(first)));
    expect(json?.output.type).toBe("json");
    expect(text?.output.type).toBe("text");
    expect(trimmedFlags(trimHistory(withFirstTurn(first))).slice(0, 2)).toEqual(
      [true, true],
    );
  });

  test("keeps small results beside a large one", () => {
    const first = turn(1, [
      jsonResult("s1", small),
      jsonResult("l", big),
      textResult("s2", small),
    ]);
    const results = resultsOf(trimHistory(withFirstTurn(first)));
    expect(results[0]).toEqual(jsonResult("s1", small));
    expect(JSON.stringify(results[1])).not.toContain(big);
    expect(results[2]).toEqual(textResult("s2", small));
  });

  test("trims a result carried by an assistant message", () => {
    const answered: AssistantModelMessage = {
      role: "assistant",
      content: [
        {
          type: "tool-call",
          toolCallId: "search",
          toolName: "webSearch",
          input: { query: "beta" },
        },
        {
          type: "tool-result",
          toolCallId: "search",
          toolName: "webSearch",
          output: { type: "json", value: { payload: big } },
        },
        { type: "text", text: "found it" },
      ],
    };
    const messages = withFirstTurn([
      { role: "user", content: "search" },
      answered,
    ]);
    const result = trimHistory(messages);
    const [first] = resultsOf(result);
    expect(first).toMatchObject({
      toolCallId: "search",
      toolName: "webSearch",
      output: { type: "json" },
    });
    expect(JSON.stringify(first)).not.toContain(big);
    const trimmed = result[1]?.content;
    if (!Array.isArray(trimmed)) throw new Error("content is not parts");
    expect(trimmed).toHaveLength(3);
    expect(trimmed[0]).toEqual({
      type: "tool-call",
      toolCallId: "search",
      toolName: "webSearch",
      input: { query: "beta" },
    });
    expect(trimmed[2]).toEqual({ type: "text", text: "found it" });
  });

  test("keeps long questions, answers and tool inputs", () => {
    const first: ModelMessage[] = [
      { role: "user", content: `ask ${big}` },
      {
        role: "assistant",
        content: [
          { type: "text", text: `think ${big}` },
          {
            type: "tool-call",
            toolCallId: "c",
            toolName: "compute",
            input: { code: big },
          },
        ],
      },
      { role: "tool", content: [jsonResult("c", small)] },
      { role: "assistant", content: `answer ${big}` },
    ];
    expect(trimHistory(withFirstTurn(first)).slice(0, 4)).toEqual(first);
  });

  test("trimming twice is trimming once", () => {
    const once = trimHistory(thread(12));
    expect(trimHistory(once)).toEqual(once);
  });

  test("does not mutate its input", () => {
    const messages = thread(12);
    trimHistory(messages);
    expect(messages).toEqual(thread(12));
  });
});

const ephemeral = { anthropic: { cacheControl: { type: "ephemeral" } } };

const breakpoints = (messages: ModelMessage[]) =>
  messages.flatMap((message, index) =>
    message.providerOptions?.anthropic?.cacheControl ? [index] : [],
  );

const breakpointCount = (messages: ModelMessage[]) =>
  JSON.stringify(messages).split('"cacheControl"').length - 1;

function partsAt(messages: ModelMessage[], index: number) {
  const message = messages[index];
  if (message?.role !== "user" || typeof message.content === "string")
    throw new Error(`message ${index} is not a user message in parts`);
  return message.content;
}

describe("withTurnState", () => {
  const user = (content: string): ModelMessage => ({ role: "user", content });
  const assistant = (content: string): ModelMessage => ({
    role: "assistant",
    content,
  });
  const chat = (): ModelMessage[] => [
    user("one"),
    assistant("first"),
    user("two"),
    assistant("second"),
    user("three"),
  ];
  const state = "STATE time 10:00, view Portfolio";

  test("puts the state before the last question", () => {
    const parts = partsAt(withTurnState(chat(), state), 4);
    expect(parts).toHaveLength(2);
    const [first] = parts;
    if (first?.type !== "text") throw new Error("the state is not text");
    expect(first.text).toContain(state);
    expect(parts[1]).toEqual({ type: "text", text: "three" });
  });

  test("keeps a question made of parts, files included", () => {
    const content = [
      { type: "text" as const, text: "what is this?" },
      {
        type: "file" as const,
        data: "aGVsbG8=",
        mediaType: "application/pdf",
        filename: "statement.pdf",
      },
    ];
    const parts = partsAt(
      withTurnState(
        [user("one"), assistant("first"), { role: "user", content }],
        state,
      ),
      2,
    );
    expect(parts).toHaveLength(3);
    const [first] = parts;
    if (first?.type !== "text") throw new Error("the state is not text");
    expect(first.text).toContain(state);
    expect(parts.slice(1)).toEqual(content);
  });

  test("puts the state nowhere else", () => {
    const result = withTurnState(chat(), state);
    expect(JSON.stringify(result).split(state)).toHaveLength(2);
    expect(result.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
  });

  test("everything before the last question is the same for any state", () => {
    const morning = withTurnState(chat(), "morning").slice(0, 4);
    const evening = withTurnState(chat(), "evening").slice(0, 4);
    expect(JSON.stringify(morning)).toBe(JSON.stringify(evening));
    expect(morning.map((message) => message.content)).toEqual(
      chat()
        .slice(0, 4)
        .map((message) => message.content),
    );
  });

  test("leaves the running turn's tool calls and results alone", () => {
    const running = turn(3).slice(1, 3);
    const result = withTurnState([...chat(), ...running], state);
    expect(result).toHaveLength(7);
    expect(result.slice(5)).toEqual(running);
    expect(partsAt(result, 4)).toHaveLength(2);
  });

  describe("cache breakpoints", () => {
    test("sit just before each of the last two questions", () => {
      const result = withTurnState(chat(), state);
      expect(breakpoints(result)).toEqual([1, 3]);
      expect(breakpointCount(result)).toBe(2);
      expect(result[1]?.providerOptions).toEqual(ephemeral);
      expect(result[3]?.providerOptions).toEqual(ephemeral);
    });

    test("stay at two in a long thread, on tool messages too", () => {
      const messages: ModelMessage[] = [
        ...thread(5),
        user("six"),
        ...turn(6).slice(1, 3),
        user("seven"),
      ];
      const result = withTurnState(messages, state);
      expect(breakpoints(result)).toEqual([19, 22]);
      expect(breakpointCount(result)).toBe(2);
    });

    test("do not move while the turn runs", () => {
      const result = withTurnState([...chat(), ...turn(3).slice(1, 3)], state);
      expect(breakpoints(result)).toEqual([1, 3]);
      expect(breakpointCount(result)).toBe(2);
    });

    test("number one when the first question has nothing before it", () => {
      const result = withTurnState(chat().slice(0, 3), state);
      expect(breakpoints(result)).toEqual([1]);
      expect(breakpointCount(result)).toBe(1);
    });

    test("are absent from a single-message thread", () => {
      const result = withTurnState([user("hello")], state);
      expect(result).toHaveLength(1);
      expect(breakpointCount(result)).toBe(0);
    });

    const optionsAfter = (providerOptions: ModelMessage["providerOptions"]) => {
      const messages = chat();
      messages[3] = { role: "assistant", content: "second", providerOptions };
      return withTurnState(messages, state)[3]?.providerOptions;
    };

    test("keep the options of other providers", () => {
      expect(optionsAfter({ openai: { itemId: "msg_1" } })).toEqual({
        openai: { itemId: "msg_1" },
        ...ephemeral,
      });
    });

    test("keep the message's other Anthropic options", () => {
      expect(optionsAfter({ anthropic: { custom: true } })).toEqual({
        anthropic: { custom: true, cacheControl: { type: "ephemeral" } },
      });
    });
  });
});
