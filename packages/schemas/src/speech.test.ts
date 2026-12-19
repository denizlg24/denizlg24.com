import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import {
  isLocalSpeechModel,
  LOCAL_TRANSCRIPTION_MODEL,
  LOCAL_TTS_MODEL,
  speechRealtimeSessionRequestSchema,
  voiceTurnRequestSchema,
} from "./speech";

const ok = (schema: z.ZodType, value: unknown) =>
  schema.safeParse(value).success;

describe("local speech models", () => {
  test("names the self-hosted transcription and TTS models", () => {
    expect(LOCAL_TRANSCRIPTION_MODEL).toBe("deniz/parakeet-tdt-0.6b-v3");
    expect(LOCAL_TTS_MODEL).toBe("deniz/kokoro");
  });

  test.each(["deniz/kokoro", "deniz/parakeet-tdt-0.6b-v3", "deniz/x"])(
    "%p is local",
    (id) => {
      expect(isLocalSpeechModel(id)).toBe(true);
    },
  );

  test.each([
    "openai/gpt-4o-transcribe",
    "whisper-1",
    "deniz",
    "Deniz/kokoro",
    " deniz/kokoro",
    "openai/deniz/kokoro",
    "",
  ])("%p is not local", (id) => {
    expect(isLocalSpeechModel(id)).toBe(false);
  });
});

describe("voiceTurnRequestSchema", () => {
  const tool = {
    type: "function",
    name: "start_timer",
    description: "Start a timer.",
    parameters: {
      type: "object",
      properties: { seconds: { type: "integer" } },
    },
  };
  const items = [
    { type: "message", role: "user", text: "set a timer" },
    {
      type: "function_call",
      callId: "c1",
      name: "start_timer",
      arguments: '{"seconds":60}',
    },
    { type: "function_call_output", callId: "c1", output: "ok" },
    { type: "message", role: "assistant", text: "Done, sir." },
  ];
  const request = { instructions: "You are Jarvis.", tools: [tool], items };

  test("accepts instructions, a function tool and all three item kinds", () => {
    expect(ok(voiceTurnRequestSchema, request)).toBe(true);
  });

  test("accepts a tool without a description", () => {
    const { description: _omitted, ...bare } = tool;
    expect(ok(voiceTurnRequestSchema, { ...request, tools: [bare] })).toBe(
      true,
    );
  });

  test("accepts an empty conversation and no tools", () => {
    expect(
      ok(voiceTurnRequestSchema, { instructions: "", tools: [], items: [] }),
    ).toBe(true);
  });

  test("accepts a user message with images", () => {
    expect(
      ok(voiceTurnRequestSchema, {
        ...request,
        items: [
          {
            type: "message",
            role: "user",
            text: "what is this",
            images: ["data:image/jpeg;base64,AAAA"],
          },
        ],
      }),
    ).toBe(true);
  });

  test("rejects an unknown item type", () => {
    expect(
      ok(voiceTurnRequestSchema, {
        ...request,
        items: [...items, { type: "reasoning", text: "hmm" }],
      }),
    ).toBe(false);
  });

  test("rejects a function call with an empty call id", () => {
    expect(
      ok(voiceTurnRequestSchema, {
        ...request,
        items: [
          { type: "function_call", callId: "", name: "x", arguments: "{}" },
        ],
      }),
    ).toBe(false);
  });

  test("rejects a tool whose type is not function", () => {
    expect(
      ok(voiceTurnRequestSchema, {
        ...request,
        tools: [{ ...tool, type: "web_search" }],
      }),
    ).toBe(false);
  });

  test("accepts eight images on a user message and rejects nine", () => {
    const withImages = (count: number) => ({
      ...request,
      items: [
        {
          type: "message",
          role: "user",
          text: "look",
          images: Array.from(
            { length: count },
            () => "data:image/jpeg;base64,AAAA",
          ),
        },
      ],
    });
    expect(ok(voiceTurnRequestSchema, withImages(8))).toBe(true);
    expect(ok(voiceTurnRequestSchema, withImages(9))).toBe(false);
  });

  test("rejects a message role other than user or assistant", () => {
    expect(
      ok(voiceTurnRequestSchema, {
        ...request,
        items: [{ type: "message", role: "system", text: "x" }],
      }),
    ).toBe(false);
  });
});

describe("speechRealtimeSessionRequestSchema", () => {
  const request = {
    session: {
      instructions: "You are Jarvis.",
      tools: [
        {
          type: "function",
          name: "get_weather",
          parameters: { type: "object", properties: {} },
        },
      ],
      voice: "bm_george",
      turnDetection: { eagerness: "auto" },
    },
    llm: {
      url: "https://denizlg24.com/api/jarvis/voice/turn",
      token: "0123456789abcdef",
    },
  };
  const withEagerness = (eagerness: string) => ({
    ...request,
    session: { ...request.session, turnDetection: { eagerness } },
  });
  const withToken = (token: string) => ({
    ...request,
    llm: { ...request.llm, token },
  });

  test("accepts a complete session", () => {
    expect(ok(speechRealtimeSessionRequestSchema, request)).toBe(true);
  });

  test.each(["low", "medium", "high", "auto"])(
    "accepts %p eagerness",
    (eagerness) => {
      expect(
        ok(speechRealtimeSessionRequestSchema, withEagerness(eagerness)),
      ).toBe(true);
    },
  );

  test("rejects eager eagerness", () => {
    expect(ok(speechRealtimeSessionRequestSchema, withEagerness("eager"))).toBe(
      false,
    );
  });

  test("accepts a 16-character token and rejects a 15-character one", () => {
    expect(
      ok(speechRealtimeSessionRequestSchema, withToken("x".repeat(16))),
    ).toBe(true);
    expect(
      ok(speechRealtimeSessionRequestSchema, withToken("x".repeat(15))),
    ).toBe(false);
  });

  test("rejects an llm url that is not a URL", () => {
    expect(
      ok(speechRealtimeSessionRequestSchema, {
        ...request,
        llm: { ...request.llm, url: "not a url" },
      }),
    ).toBe(false);
  });

  test("accepts ttlSeconds from 10 to 900", () => {
    for (const ttlSeconds of [10, 300, 900]) {
      expect(
        ok(speechRealtimeSessionRequestSchema, { ...request, ttlSeconds }),
      ).toBe(true);
    }
  });

  test.each([9, 901, 0, -1])("rejects ttlSeconds %p", (ttlSeconds) => {
    expect(
      ok(speechRealtimeSessionRequestSchema, { ...request, ttlSeconds }),
    ).toBe(false);
  });

  test("requires the llm endpoint", () => {
    const { llm: _omitted, ...rest } = request;
    expect(ok(speechRealtimeSessionRequestSchema, rest)).toBe(false);
  });
});
