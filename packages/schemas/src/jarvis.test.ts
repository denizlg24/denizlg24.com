import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  isJarvisDeviceTool,
  JARVIS_COMPOSE_VIEW_TOOL,
  JARVIS_DEVICE_TOOL_NAMES,
  JARVIS_DEVICE_TOOLS,
  JARVIS_LOCAL_VOICES,
  JARVIS_OPENAI_VOICES,
  JARVIS_VOICES,
  jarvisComposeViewInputSchema,
  jarvisSessionRequestSchema,
  jarvisToolCallSchema,
  jarvisToolResultSchema,
  jarvisTranscriptSchema,
  jarvisUsageSchema,
  jarvisVoiceSchema,
} from "./jarvis";
import { type JarvisView, jarvisViewSchema } from "./jarvis-view";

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
  "show_view",
  "dismiss_view",
  "pin_view",
  "set_wakeup",
  "get_wakeup",
  "cancel_wakeup",
  "look",
  "get_location",
  "remind_at_place",
  "list_place_reminders",
  "cancel_place_reminder",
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

  test("are declared in order", () => {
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
    "compose_view",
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

describe("set_wakeup", () => {
  const input = JARVIS_DEVICE_TOOLS.set_wakeup.input;

  test("takes a 24-hour HH:mm time", () => {
    expect(ok(input, { time: "07:00" })).toBe(true);
    expect(ok(input, { time: "00:00" })).toBe(true);
    expect(ok(input, { time: "23:59" })).toBe(true);
  });

  test.each(["7:00", "24:00", "07:60", ""])("rejects the time %p", (time) => {
    expect(ok(input, { time })).toBe(false);
  });

  test("requires a time", () => {
    expect(ok(input, {})).toBe(false);
  });

  test("accepts an optional YYYY-MM-DD date", () => {
    expect(ok(input, { time: "07:00", date: "2026-12-06" })).toBe(true);
    expect(ok(input, { time: "07:00", date: "2026-12-6" })).toBe(false);
    expect(ok(input, { time: "07:00", date: "06/12/2026" })).toBe(false);
  });

  test("a song needs a query of 1 to 200 characters", () => {
    expect(ok(input, { time: "07:00", song: { query: "Clair de Lune" } })).toBe(
      true,
    );
    expect(ok(input, { time: "07:00", song: { query: "x".repeat(200) } })).toBe(
      true,
    );
    expect(ok(input, { time: "07:00", song: { query: "x".repeat(201) } })).toBe(
      false,
    );
    expect(ok(input, { time: "07:00", song: { query: "" } })).toBe(false);
    expect(ok(input, { time: "07:00", song: {} })).toBe(false);
  });

  test.each(["song", "album", "playlist", "artist"])(
    "a song may be a %p",
    (kind) => {
      expect(ok(input, { time: "07:00", song: { query: "q", kind } })).toBe(
        true,
      );
    },
  );

  test("rejects another song kind", () => {
    expect(
      ok(input, { time: "07:00", song: { query: "q", kind: "track" } }),
    ).toBe(false);
  });

  test("plays music for whole seconds from 0 to 900", () => {
    expect(ok(input, { time: "07:00", music_seconds: 0 })).toBe(true);
    expect(ok(input, { time: "07:00", music_seconds: 900 })).toBe(true);
  });

  test.each([-1, 901, 1.5])("rejects %p music seconds", (music_seconds) => {
    expect(ok(input, { time: "07:00", music_seconds })).toBe(false);
  });

  test("accepts every field together", () => {
    expect(
      ok(input, {
        time: "06:45",
        date: "2026-12-07",
        song: { query: "Morning Mood", kind: "song" },
        music_seconds: 120,
      }),
    ).toBe(true);
  });
});

describe("look", () => {
  const input = JARVIS_DEVICE_TOOLS.look.input;

  test.each(["camera", "screenshot", "photo"])("looks at the %p", (source) => {
    expect(ok(input, { source })).toBe(true);
  });

  test("rejects another source", () => {
    expect(ok(input, { source: "video" })).toBe(false);
  });

  test("requires a source", () => {
    expect(ok(input, {})).toBe(false);
  });
});

describe("remind_at_place", () => {
  const input = JARVIS_DEVICE_TOOLS.remind_at_place.input;
  const reminder = { place: "Home", on: "arrive", message: "Water the plants" };

  test("takes a place, a trigger and a message", () => {
    expect(ok(input, reminder)).toBe(true);
    expect(ok(input, { ...reminder, on: "leave" })).toBe(true);
  });

  test.each(["place", "on", "message"] as const)("requires %s", (key) => {
    const { [key]: _omitted, ...rest } = reminder;
    expect(ok(input, rest)).toBe(false);
  });

  test("rejects a trigger other than arrive or leave", () => {
    expect(ok(input, { ...reminder, on: "enter" })).toBe(false);
  });

  test.each(["place", "message"] as const)(
    "%s is 1 to 200 characters",
    (key) => {
      expect(ok(input, { ...reminder, [key]: "x".repeat(200) })).toBe(true);
      expect(ok(input, { ...reminder, [key]: "x".repeat(201) })).toBe(false);
      expect(ok(input, { ...reminder, [key]: "" })).toBe(false);
    },
  );

  test("takes a whole radius from 100 to 5000 metres", () => {
    expect(ok(input, { ...reminder, radius_m: 100 })).toBe(true);
    expect(ok(input, { ...reminder, radius_m: 5000 })).toBe(true);
  });

  test.each([99, 5001, 150.5])("rejects a radius of %p", (radius_m) => {
    expect(ok(input, { ...reminder, radius_m })).toBe(false);
  });

  test("repeat is a boolean", () => {
    expect(ok(input, { ...reminder, repeat: true })).toBe(true);
    expect(ok(input, { ...reminder, repeat: false })).toBe(true);
    expect(ok(input, { ...reminder, repeat: "yes" })).toBe(false);
  });
});

const sampleView: JarvisView = {
  title: "Spend",
  request: "what did I spend this week",
  blocks: [
    {
      type: "stats",
      items: [{ label: "Week", value: "€212", tone: "warning" }],
    },
    {
      type: "chart",
      kind: "bar",
      series: [
        {
          label: "€",
          points: [
            { x: "Mon", y: 40 },
            { x: "Tue", y: 172 },
          ],
        },
      ],
    },
  ],
};

describe("show_view", () => {
  const input = JARVIS_DEVICE_TOOLS.show_view.input;

  test("takes a view", () => {
    expect(ok(input, sampleView)).toBe(true);
  });

  test.each([
    ["a valid view", sampleView],
    ["a view with a subtitle", { ...sampleView, subtitle: "this week" }],
    ["a view with no blocks", { ...sampleView, blocks: [] }],
    [
      "a view with 41 blocks",
      {
        ...sampleView,
        blocks: Array.from({ length: 41 }, () => ({ type: "divider" })),
      },
    ],
    ["a view without a title", { request: "r", blocks: [{ type: "divider" }] }],
    [
      "a view with an 81-character title",
      { ...sampleView, title: "x".repeat(81) },
    ],
    [
      "a view with an unknown block",
      { ...sampleView, blocks: [{ type: "video" }] },
    ],
    ["an empty object", {}],
  ])("agrees with jarvisViewSchema on %s", (_label, value) => {
    expect(ok(input, value)).toBe(ok(jarvisViewSchema, value));
  });
});

describe("tools that take no arguments", () => {
  test.each([
    "dismiss_view",
    "pin_view",
    "get_wakeup",
    "cancel_wakeup",
    "get_location",
    "list_place_reminders",
  ] as const)("%s accepts an empty object", (name) => {
    expect(ok(JARVIS_DEVICE_TOOLS[name].input, {})).toBe(true);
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

describe("session request modes and device context", () => {
  const session = (extra: Record<string, unknown>) =>
    ok(jarvisSessionRequestSchema, { timeZone: "Europe/Lisbon", ...extra });

  test.each(["talk", "brief", "alert"])("accepts the %p mode", (mode) => {
    expect(session({ mode })).toBe(true);
  });

  test("rejects another mode", () => {
    expect(session({ mode: "chat" })).toBe(false);
  });

  test("accepts an alert id", () => {
    expect(session({ mode: "alert", alertId: "a1" })).toBe(true);
  });

  test("still requires a time zone when device context is sent", () => {
    expect(
      ok(jarvisSessionRequestSchema, { device: { weather: "Clear" } }),
    ).toBe(false);
  });

  test("accepts a full device context", () => {
    expect(
      session({
        mode: "brief",
        device: {
          location: {
            latitude: 41.1579,
            longitude: -8.6291,
            accuracy: 12,
            place: "Porto",
          },
          weather: "Clear, 14°",
          battery: { level: 0.42, charging: false },
          nowPlaying: "Bon Iver — Holocene",
        },
      }),
    ).toBe(true);
  });

  test("accepts an empty device context", () => {
    expect(session({ device: {} })).toBe(true);
  });

  test("accepts latitude and longitude at their limits", () => {
    for (const [latitude, longitude] of [
      [-90, -180],
      [90, 180],
      [0, 0],
    ]) {
      expect(session({ device: { location: { latitude, longitude } } })).toBe(
        true,
      );
    }
  });

  test.each([
    [90.0001, 0],
    [-91, 0],
    [0, 180.0001],
    [0, -181],
  ])("rejects latitude %p, longitude %p", (latitude, longitude) => {
    expect(session({ device: { location: { latitude, longitude } } })).toBe(
      false,
    );
  });

  test("location requires both coordinates", () => {
    expect(session({ device: { location: { latitude: 41 } } })).toBe(false);
    expect(session({ device: { location: { longitude: -8 } } })).toBe(false);
  });

  test("accuracy is not negative", () => {
    expect(
      session({
        device: { location: { latitude: 0, longitude: 0, accuracy: 0 } },
      }),
    ).toBe(true);
    expect(
      session({
        device: { location: { latitude: 0, longitude: 0, accuracy: -1 } },
      }),
    ).toBe(false);
  });

  test("caps weather at 2000 characters", () => {
    expect(session({ device: { weather: "x".repeat(2000) } })).toBe(true);
    expect(session({ device: { weather: "x".repeat(2001) } })).toBe(false);
  });

  test("battery level runs from 0 to 1", () => {
    expect(session({ device: { battery: { level: 0, charging: true } } })).toBe(
      true,
    );
    expect(
      session({ device: { battery: { level: 1, charging: false } } }),
    ).toBe(true);
  });

  test.each([1.5, -0.1])("rejects a battery level of %p", (level) => {
    expect(session({ device: { battery: { level, charging: true } } })).toBe(
      false,
    );
  });

  test("battery charging is a required boolean", () => {
    expect(session({ device: { battery: { level: 0.5 } } })).toBe(false);
    expect(
      session({ device: { battery: { level: 0.5, charging: "yes" } } }),
    ).toBe(false);
  });
});

describe("jarvisToolResultSchema", () => {
  test("accepts an output and an ok flag", () => {
    expect(ok(jarvisToolResultSchema, { output: "done", ok: true })).toBe(true);
  });

  test("accepts a valid view", () => {
    expect(
      ok(jarvisToolResultSchema, {
        output: "shown",
        ok: true,
        view: sampleView,
      }),
    ).toBe(true);
  });

  test("rejects an invalid view", () => {
    expect(
      ok(jarvisToolResultSchema, {
        output: "shown",
        ok: true,
        view: { ...sampleView, blocks: [] },
      }),
    ).toBe(false);
    expect(
      ok(jarvisToolResultSchema, {
        output: "shown",
        ok: true,
        view: { title: "t" },
      }),
    ).toBe(false);
  });

  test("keeps the view when parsing", () => {
    const parsed = jarvisToolResultSchema.parse({
      output: "shown",
      ok: true,
      view: sampleView,
    });
    expect(parsed.view).toEqual(sampleView);
  });
});

describe("compose_view", () => {
  test("is named compose_view", () => {
    expect(JARVIS_COMPOSE_VIEW_TOOL).toBe("compose_view");
  });

  test("takes a request of 1 to 500 characters", () => {
    expect(ok(jarvisComposeViewInputSchema, { request: "my week" })).toBe(true);
    expect(ok(jarvisComposeViewInputSchema, { request: "x".repeat(500) })).toBe(
      true,
    );
    expect(ok(jarvisComposeViewInputSchema, { request: "x".repeat(501) })).toBe(
      false,
    );
    expect(ok(jarvisComposeViewInputSchema, { request: "" })).toBe(false);
    expect(ok(jarvisComposeViewInputSchema, {})).toBe(false);
  });

  test("pin is an optional boolean", () => {
    expect(
      ok(jarvisComposeViewInputSchema, { request: "my week", pin: true }),
    ).toBe(true);
    expect(
      ok(jarvisComposeViewInputSchema, { request: "my week", pin: "yes" }),
    ).toBe(false);
  });
});

describe("jarvisVoiceSchema", () => {
  test("the local voices include bm_george and the OpenAI voices include marin", () => {
    expect(JARVIS_LOCAL_VOICES).toContain("bm_george");
    expect(JARVIS_OPENAI_VOICES).toContain("marin");
  });

  test("every voice is either local or OpenAI, never both", () => {
    expect([...JARVIS_VOICES].sort()).toEqual(
      [...JARVIS_LOCAL_VOICES, ...JARVIS_OPENAI_VOICES].sort(),
    );
    const openai = new Set<string>(JARVIS_OPENAI_VOICES);
    expect(JARVIS_LOCAL_VOICES.filter((voice) => openai.has(voice))).toEqual(
      [],
    );
  });

  test.each([...JARVIS_LOCAL_VOICES])("accepts the local voice %p", (voice) => {
    expect(ok(jarvisVoiceSchema, voice)).toBe(true);
  });

  test.each([...JARVIS_OPENAI_VOICES])(
    "accepts the OpenAI voice %p",
    (voice) => {
      expect(ok(jarvisVoiceSchema, voice)).toBe(true);
    },
  );

  test.each(["jarvis", "", "BM_GEORGE", "Marin"])("rejects %p", (voice) => {
    expect(ok(jarvisVoiceSchema, voice)).toBe(false);
  });

  test("a session request accepts a local voice", () => {
    expect(
      ok(jarvisSessionRequestSchema, { timeZone: "UTC", voice: "bm_george" }),
    ).toBe(true);
  });
});
