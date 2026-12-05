import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  isJarvisDeviceTool,
  JARVIS_DEVICE_TOOL_NAMES,
  JARVIS_DEVICE_TOOLS,
  JARVIS_VOICES,
  jarvisSessionRequestSchema,
  jarvisToolCallSchema,
  jarvisTranscriptSchema,
  jarvisUsageSchema,
} from "./jarvis";

const EXPECTED_TOOLS = [
  "set_alarm",
  "start_timer",
  "list_alarms",
  "cancel_alarm",
  "schedule_notification",
  "list_notifications",
  "cancel_notification",
  "add_reminder",
  "list_reminders",
  "complete_reminder",
  "play_music",
  "music_control",
  "open_url",
  "run_shortcut",
  "set_clipboard",
  "get_weather",
  "device_status",
  "end_session",
];

const ok = (schema: z.ZodType, value: unknown) =>
  schema.safeParse(value).success;

describe("device tools", () => {
  test("are exactly the phone-side tools", () => {
    expect(Array.from<string>(JARVIS_DEVICE_TOOL_NAMES).sort()).toEqual(
      [...EXPECTED_TOOLS].sort(),
    );
    expect(Object.keys(JARVIS_DEVICE_TOOLS).sort()).toEqual(
      [...EXPECTED_TOOLS].sort(),
    );
  });

  test("are declared in order, get_weather between set_clipboard and device_status", () => {
    expect(Array.from<string>(JARVIS_DEVICE_TOOL_NAMES)).toEqual(
      EXPECTED_TOOLS,
    );
  });

  test("are recognised by name", () => {
    for (const name of EXPECTED_TOOLS) {
      expect(isJarvisDeviceTool(name)).toBe(true);
    }
  });

  test.each([
    "catalog_read",
    "delegate_to_agent",
    "toString",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "",
    "SET_ALARM",
  ])("does not treat %p as a device tool", (name) => {
    expect(isJarvisDeviceTool(name)).toBe(false);
  });

  test("each has a description and an object JSON schema", () => {
    for (const name of JARVIS_DEVICE_TOOL_NAMES) {
      const tool = JARVIS_DEVICE_TOOLS[name];
      expect(tool.description.trim().length).toBeGreaterThan(0);
      const schema = z.toJSONSchema(tool.input);
      expect(schema.type).toBe("object");
    }
  });
});

describe("set_alarm", () => {
  const input = JARVIS_DEVICE_TOOLS.set_alarm.input;

  test("takes a 24-hour HH:mm time", () => {
    expect(ok(input, { time: "07:30" })).toBe(true);
    expect(ok(input, { time: "00:00" })).toBe(true);
    expect(ok(input, { time: "23:59" })).toBe(true);
  });

  test.each(["7:30", "24:00", "07:60", "0730", "07:30:00", ""])(
    "rejects the time %p",
    (time) => {
      expect(ok(input, { time })).toBe(false);
    },
  );

  test("requires a time", () => {
    expect(ok(input, {})).toBe(false);
  });

  test("accepts an optional YYYY-MM-DD date", () => {
    expect(ok(input, { time: "07:30", date: "2026-12-05" })).toBe(true);
    expect(ok(input, { time: "07:30", date: "2026-12-5" })).toBe(false);
    expect(ok(input, { time: "07:30", date: "05/12/2026" })).toBe(false);
  });

  test("accepts up to seven named weekdays", () => {
    const week = [
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
      "saturday",
      "sunday",
    ];
    expect(ok(input, { time: "07:30", weekdays: ["monday", "friday"] })).toBe(
      true,
    );
    expect(ok(input, { time: "07:30", weekdays: week })).toBe(true);
    expect(ok(input, { time: "07:30", weekdays: [...week, "monday"] })).toBe(
      false,
    );
    expect(ok(input, { time: "07:30", weekdays: ["funday"] })).toBe(false);
    expect(ok(input, { time: "07:30", weekdays: ["Monday"] })).toBe(false);
  });

  test("caps the label at 60 characters", () => {
    expect(ok(input, { time: "07:30", label: "x".repeat(60) })).toBe(true);
    expect(ok(input, { time: "07:30", label: "x".repeat(61) })).toBe(false);
  });
});

describe("start_timer", () => {
  const input = JARVIS_DEVICE_TOOLS.start_timer.input;

  test("takes whole seconds from 1 to 86400", () => {
    expect(ok(input, { seconds: 1 })).toBe(true);
    expect(ok(input, { seconds: 300 })).toBe(true);
    expect(ok(input, { seconds: 86_400 })).toBe(true);
  });

  test.each([0, -5, 86_401, 1.5])("rejects %p seconds", (seconds) => {
    expect(ok(input, { seconds })).toBe(false);
  });
});

describe("schedule_notification", () => {
  const input = JARVIS_DEVICE_TOOLS.schedule_notification.input;

  test("requires a title of 1 to 120 characters", () => {
    expect(ok(input, { title: "Stretch" })).toBe(true);
    expect(ok(input, { title: "x".repeat(120) })).toBe(true);
    expect(ok(input, { title: "x".repeat(121) })).toBe(false);
    expect(ok(input, { title: "" })).toBe(false);
    expect(ok(input, {})).toBe(false);
  });

  test("accepts a local time with or without seconds", () => {
    expect(ok(input, { title: "t", at: "2026-12-05T07:30" })).toBe(true);
    expect(ok(input, { title: "t", at: "2026-12-05T07:30:15" })).toBe(true);
  });

  test.each([
    "2026-12-05T07:30Z",
    "2026-12-05T07:30:00Z",
    "2026-12-05T07:30+01:00",
    "2026-12-05 07:30",
    "2026-12-05",
  ])("rejects the time %p", (at) => {
    expect(ok(input, { title: "t", at })).toBe(false);
  });

  test("takes a whole positive delay in seconds", () => {
    expect(ok(input, { title: "t", in_seconds: 1 })).toBe(true);
    expect(ok(input, { title: "t", in_seconds: 0 })).toBe(false);
    expect(ok(input, { title: "t", in_seconds: 2.5 })).toBe(false);
  });

  test("repeats none, daily or weekly", () => {
    for (const repeat of ["none", "daily", "weekly"]) {
      expect(ok(input, { title: "t", repeat })).toBe(true);
    }
    expect(ok(input, { title: "t", repeat: "monthly" })).toBe(false);
  });

  test("time_sensitive is a boolean", () => {
    expect(ok(input, { title: "t", time_sensitive: true })).toBe(true);
    expect(ok(input, { title: "t", time_sensitive: "yes" })).toBe(false);
  });
});

describe("music_control", () => {
  const input = JARVIS_DEVICE_TOOLS.music_control.input;

  test.each(["pause", "resume", "next", "previous", "now_playing", "restart"])(
    "accepts %p",
    (action) => {
      expect(ok(input, { action })).toBe(true);
    },
  );

  test("rejects anything else", () => {
    expect(ok(input, { action: "shuffle" })).toBe(false);
    expect(ok(input, {})).toBe(false);
  });
});

describe("get_weather", () => {
  const input = JARVIS_DEVICE_TOOLS.get_weather.input;

  test("is a device tool", () => {
    expect(isJarvisDeviceTool("get_weather")).toBe(true);
  });

  test("takes no arguments", () => {
    expect(ok(input, {})).toBe(true);
  });

  test("caps the place at 120 characters", () => {
    expect(ok(input, { place: "Porto" })).toBe(true);
    expect(ok(input, { place: "x".repeat(120) })).toBe(true);
    expect(ok(input, { place: "x".repeat(121) })).toBe(false);
    expect(ok(input, { place: 42 })).toBe(false);
  });

  test("takes whole days from 1 to 10", () => {
    expect(ok(input, { days: 1 })).toBe(true);
    expect(ok(input, { days: 10 })).toBe(true);
    expect(ok(input, { place: "Porto", days: 3 })).toBe(true);
  });

  test.each([0, 11, 2.5])("rejects %p days", (days) => {
    expect(ok(input, { days })).toBe(false);
  });
});

describe("jarvisSessionRequestSchema", () => {
  test("requires a non-empty time zone", () => {
    expect(ok(jarvisSessionRequestSchema, { timeZone: "Europe/Lisbon" })).toBe(
      true,
    );
    expect(ok(jarvisSessionRequestSchema, { timeZone: "" })).toBe(false);
    expect(ok(jarvisSessionRequestSchema, {})).toBe(false);
  });

  test("accepts a known voice only", () => {
    expect(JARVIS_VOICES).toContain("marin");
    for (const voice of JARVIS_VOICES) {
      expect(ok(jarvisSessionRequestSchema, { timeZone: "UTC", voice })).toBe(
        true,
      );
    }
    expect(
      ok(jarvisSessionRequestSchema, { timeZone: "UTC", voice: "jarvis" }),
    ).toBe(false);
  });

  test("accepts low, medium, high or auto eagerness", () => {
    for (const eagerness of ["low", "medium", "high", "auto"]) {
      expect(
        ok(jarvisSessionRequestSchema, { timeZone: "UTC", eagerness }),
      ).toBe(true);
    }
    expect(
      ok(jarvisSessionRequestSchema, { timeZone: "UTC", eagerness: "eager" }),
    ).toBe(false);
  });

  test("accepts an optional conversation id", () => {
    expect(
      ok(jarvisSessionRequestSchema, {
        timeZone: "UTC",
        voice: "marin",
        eagerness: "auto",
        conversationId: "c1",
      }),
    ).toBe(true);
  });
});

describe("jarvisToolCallSchema", () => {
  const call = {
    conversationId: "c1",
    callId: "call_1",
    name: "catalog_read",
    arguments: '{"resource":"web_notes"}',
  };

  test("accepts a complete call", () => {
    expect(ok(jarvisToolCallSchema, call)).toBe(true);
    expect(ok(jarvisToolCallSchema, { ...call, arguments: "" })).toBe(true);
  });

  test.each(["conversationId", "callId", "name"] as const)(
    "requires a non-empty %s",
    (key) => {
      expect(ok(jarvisToolCallSchema, { ...call, [key]: "" })).toBe(false);
      const { [key]: _omitted, ...rest } = call;
      expect(ok(jarvisToolCallSchema, rest)).toBe(false);
    },
  );

  test("arguments must be a string", () => {
    expect(
      ok(jarvisToolCallSchema, { ...call, arguments: { resource: "x" } }),
    ).toBe(false);
    const { arguments: _omitted, ...rest } = call;
    expect(ok(jarvisToolCallSchema, rest)).toBe(false);
  });
});

describe("jarvisTranscriptSchema", () => {
  const turn = {
    id: "item_1",
    role: "user",
    text: "Wake me at seven",
    at: "2026-12-05T07:00:00.000Z",
  };

  test("accepts user and assistant turns", () => {
    expect(
      ok(jarvisTranscriptSchema, {
        turns: [turn, { ...turn, id: "item_2", role: "assistant" }],
      }),
    ).toBe(true);
    expect(ok(jarvisTranscriptSchema, { turns: [] })).toBe(true);
  });

  test("rejects other roles", () => {
    expect(
      ok(jarvisTranscriptSchema, { turns: [{ ...turn, role: "system" }] }),
    ).toBe(false);
  });

  test("rejects a non-ISO timestamp", () => {
    expect(
      ok(jarvisTranscriptSchema, { turns: [{ ...turn, at: "yesterday" }] }),
    ).toBe(false);
    expect(
      ok(jarvisTranscriptSchema, {
        turns: [{ ...turn, at: "Sat Dec 05 2026 07:00:00" }],
      }),
    ).toBe(false);
  });
});

describe("jarvisUsageSchema", () => {
  test("requires a model", () => {
    expect(ok(jarvisUsageSchema, { usage: {} })).toBe(false);
  });

  test("defaults missing token counts to zero", () => {
    const parsed = jarvisUsageSchema.parse({
      model: "gpt-realtime-2.1",
      usage: {},
    });
    expect(parsed.usage.input_tokens).toBe(0);
    expect(parsed.usage.output_tokens).toBe(0);
    expect(parsed.usage.input_token_details).toBeUndefined();
    expect(parsed.usage.output_token_details).toBeUndefined();
  });

  test("keeps provided counts and details", () => {
    const parsed = jarvisUsageSchema.parse({
      model: "gpt-realtime-2.1",
      usage: {
        input_tokens: 1200,
        output_tokens: 300,
        input_token_details: {
          audio_tokens: 1000,
          text_tokens: 200,
          cached_tokens: 64,
        },
        output_token_details: { audio_tokens: 250, text_tokens: 50 },
      },
      conversationId: "c1",
    });
    expect(parsed.usage).toEqual({
      input_tokens: 1200,
      output_tokens: 300,
      input_token_details: {
        audio_tokens: 1000,
        text_tokens: 200,
        cached_tokens: 64,
      },
      output_token_details: { audio_tokens: 250, text_tokens: 50 },
    });
  });

  test.each([-1, 1.5])("rejects a token count of %p", (count) => {
    expect(
      ok(jarvisUsageSchema, {
        model: "m",
        usage: { input_tokens: count },
      }),
    ).toBe(false);
    expect(
      ok(jarvisUsageSchema, {
        model: "m",
        usage: { output_tokens: count },
      }),
    ).toBe(false);
  });
});
