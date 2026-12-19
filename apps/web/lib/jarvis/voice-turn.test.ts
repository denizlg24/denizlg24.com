import { describe, expect, mock, test } from "bun:test";
import type { VoiceTurnItem } from "@repo/schemas";
import type { ModelMessage } from "ai";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";

mock.module("server-only", () => ({}));
mock.module("@/lib/llm-service", () => ({
  streamVoiceTurn: async () => {
    throw new Error("streamVoiceTurn is not under test");
  },
}));
mock.module("@/lib/llm-model-settings", () => ({
  getJarvisVoiceModel: async () => "test/voice-model",
}));

const { voiceTurnMessages } = await import("./voice-turn");

const OPENER = "(The session has just opened. Speak first.)";
const opener: ModelMessage = { role: "user", content: OPENER };

const user = (text: string, images?: string[]): VoiceTurnItem =>
  images === undefined
    ? { type: "message", role: "user", text }
    : { type: "message", role: "user", text, images };
const assistant = (text: string): VoiceTurnItem => ({
  type: "message",
  role: "assistant",
  text,
});
const call = (callId: string, name: string, args: string): VoiceTurnItem => ({
  type: "function_call",
  callId,
  name,
  arguments: args,
});
const output = (callId: string, value: string): VoiceTurnItem => ({
  type: "function_call_output",
  callId,
  output: value,
});

const userText = (text: string): ModelMessage => ({
  role: "user",
  content: [{ type: "text", text }],
});

describe("voiceTurnMessages: user messages", () => {
  test("a user message with text becomes a user message with one text part", () => {
    expect(voiceTurnMessages([user("what's on today")])).toEqual([
      userText("what's on today"),
    ]);
  });

  test("images follow the text as file parts with their media type and base64 data", () => {
    expect(
      voiceTurnMessages([
        user("what is this", [
          "data:image/jpeg;base64,AAAA",
          "data:image/png;base64,iVBORw0KGgo=",
        ]),
      ]),
    ).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "what is this" },
          { type: "file", mediaType: "image/jpeg", data: "AAAA" },
          { type: "file", mediaType: "image/png", data: "iVBORw0KGgo=" },
        ],
      },
    ]);
  });

  test("image strings that are not base64 data URLs are skipped", () => {
    expect(
      voiceTurnMessages([
        user("look", [
          "https://example.com/photo.jpg",
          "data:image/png;base64,BBBB",
          "data:text/plain,hello",
          "not a url at all",
          "",
        ]),
      ]),
    ).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "file", mediaType: "image/png", data: "BBBB" },
        ],
      },
    ]);
  });

  test("a user message with blank text and no images produces nothing", () => {
    expect(
      voiceTurnMessages([user("hello"), user("   "), assistant("Sir.")]),
    ).toEqual([
      userText("hello"),
      { role: "assistant", content: [{ type: "text", text: "Sir." }] },
    ]);
  });

  test("a user message with blank text and only unusable images produces nothing", () => {
    expect(
      voiceTurnMessages([
        user("hello"),
        user("", ["https://example.com/a.jpg"]),
      ]),
    ).toEqual([userText("hello")]);
  });

  test("a user message with blank text but a usable image is kept with that image", () => {
    const messages = voiceTurnMessages([
      user("", ["data:image/jpeg;base64,CCCC"]),
    ]);
    expect(messages).toHaveLength(1);
    const [first] = messages;
    expect(first?.role).toBe("user");
    expect(first?.content).toContainEqual({
      type: "file",
      mediaType: "image/jpeg",
      data: "CCCC",
    });
  });
});

describe("voiceTurnMessages: assistant messages", () => {
  test("consecutive assistant texts merge into one assistant message", () => {
    expect(
      voiceTurnMessages([
        user("hi"),
        assistant("Good evening."),
        assistant("Sir."),
      ]),
    ).toEqual([
      userText("hi"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Good evening." },
          { type: "text", text: "Sir." },
        ],
      },
    ]);
  });

  test("assistant text and the answered calls after it form one assistant message, then one tool message", () => {
    expect(
      voiceTurnMessages([
        user("weather and battery"),
        assistant("Checking."),
        call("c1", "get_weather", '{"place":"Porto"}'),
        call("c2", "device_status", "{}"),
        output("c1", "Clear, 14°"),
        output("c2", "Battery 42%"),
      ]),
    ).toEqual([
      userText("weather and battery"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "Checking." },
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "get_weather",
            input: { place: "Porto" },
          },
          {
            type: "tool-call",
            toolCallId: "c2",
            toolName: "device_status",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "get_weather",
            output: { type: "text", value: "Clear, 14°" },
          },
          {
            type: "tool-result",
            toolCallId: "c2",
            toolName: "device_status",
            output: { type: "text", value: "Battery 42%" },
          },
        ],
      },
    ]);
  });

  test("blank assistant text produces nothing", () => {
    expect(
      voiceTurnMessages([user("hello"), assistant(""), assistant("  \n ")]),
    ).toEqual([userText("hello")]);
  });
});

describe("voiceTurnMessages: tool call arguments", () => {
  const inputFor = (args: string) => {
    const messages = voiceTurnMessages([
      user("go"),
      call("c1", "start_timer", args),
      output("c1", "ok"),
    ]);
    const second = messages[1];
    if (second?.role !== "assistant" || typeof second.content === "string") {
      throw new Error("expected an assistant message with parts");
    }
    const [part] = second.content;
    if (part?.type !== "tool-call") throw new Error("expected a tool call");
    return part.input;
  };

  test("parses the JSON arguments into the call's input", () => {
    expect(inputFor('{"seconds":60,"label":"tea"}')).toEqual({
      seconds: 60,
      label: "tea",
    });
  });

  test("empty arguments become an empty object", () => {
    expect(inputFor("")).toEqual({});
  });

  test("unparseable arguments become an empty object", () => {
    expect(inputFor('{"seconds":')).toEqual({});
    expect(inputFor("not json")).toEqual({});
  });
});

describe("voiceTurnMessages: pairing", () => {
  test("a call with no output anywhere is dropped", () => {
    expect(
      voiceTurnMessages([
        user("set an alarm"),
        assistant("One moment."),
        call("lost", "set_alarm", '{"time":"07:00"}'),
      ]),
    ).toEqual([
      userText("set an alarm"),
      { role: "assistant", content: [{ type: "text", text: "One moment." }] },
    ]);
  });

  test("an unanswered call between answered ones leaves only the answered ones", () => {
    expect(
      voiceTurnMessages([
        user("go"),
        call("lost", "play_music", '{"query":"x"}'),
        call("c1", "start_timer", '{"seconds":5}'),
        output("c1", "ok"),
      ]),
    ).toEqual([
      userText("go"),
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "start_timer",
            input: { seconds: 5 },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "start_timer",
            output: { type: "text", value: "ok" },
          },
        ],
      },
    ]);
  });

  test("an output with no matching call is dropped", () => {
    expect(
      voiceTurnMessages([
        user("hello"),
        output("ghost", "orphaned"),
        assistant("Sir."),
      ]),
    ).toEqual([
      userText("hello"),
      { role: "assistant", content: [{ type: "text", text: "Sir." }] },
    ]);
  });
});

describe("voiceTurnMessages: opening user message", () => {
  test("an empty conversation becomes just the opener", () => {
    expect(voiceTurnMessages([])).toEqual([opener]);
  });

  test("a conversation of only blank or unpaired items becomes just the opener", () => {
    expect(
      voiceTurnMessages([
        user("  "),
        assistant(""),
        call("lost", "list_alarms", "{}"),
        output("ghost", "x"),
      ]),
    ).toEqual([opener]);
  });

  test("a conversation starting with the assistant gets the opener first", () => {
    expect(voiceTurnMessages([assistant("Good morning, sir.")])).toEqual([
      opener,
      {
        role: "assistant",
        content: [{ type: "text", text: "Good morning, sir." }],
      },
    ]);
  });

  test("a conversation starting with a tool call gets the opener first", () => {
    expect(
      voiceTurnMessages([
        call("c1", "device_status", "{}"),
        output("c1", "ok"),
      ]),
    ).toEqual([
      opener,
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "device_status",
            input: {},
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "device_status",
            output: { type: "text", value: "ok" },
          },
        ],
      },
    ]);
  });

  test("a conversation starting with the user gets no opener", () => {
    const messages = voiceTurnMessages([user("hello")]);
    expect(messages).not.toContainEqual(opener);
  });
});

describe("voiceTurnMessages: composite", () => {
  test("a timer request replays as user, call, result, reply", () => {
    expect(
      voiceTurnMessages([
        user("set a timer"),
        call("c1", "start_timer", '{"seconds":60}'),
        output("c1", "ok"),
        assistant("Done, sir."),
      ]),
    ).toEqual([
      userText("set a timer"),
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "start_timer",
            input: { seconds: 60 },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "start_timer",
            output: { type: "text", value: "ok" },
          },
        ],
      },
      { role: "assistant", content: [{ type: "text", text: "Done, sir." }] },
    ]);
  });

  test("a multi-turn conversation with a look and an orphan keeps the turns in order", () => {
    expect(
      voiceTurnMessages([
        user("what am I holding"),
        call("look1", "look", '{"source":"camera"}'),
        output("look1", "Captured."),
        user("", ["data:image/jpeg;base64,QUJD"]),
        assistant("A mug, sir."),
        user("thanks"),
        call("never", "end_session", "{}"),
      ]),
    ).toEqual([
      userText("what am I holding"),
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "look1",
            toolName: "look",
            input: { source: "camera" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "look1",
            toolName: "look",
            output: { type: "text", value: "Captured." },
          },
        ],
      },
      expect.objectContaining({ role: "user" }),
      { role: "assistant", content: [{ type: "text", text: "A mug, sir." }] },
      userText("thanks"),
    ]);
  });
});
