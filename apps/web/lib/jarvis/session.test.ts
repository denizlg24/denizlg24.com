import { afterEach, describe, expect, mock, test } from "bun:test";
import {
  JARVIS_LOCAL_VOICES,
  JARVIS_OPENAI_VOICES,
  type JarvisAlert,
  type JarvisDeviceContext,
} from "@repo/schemas";

process.env.MONGODB_URI ??= "mongodb://127.0.0.1:27017/test";
process.env.MONGO_RESOURCE_URI ??= "mongodb://127.0.0.1:27017/test-resources";
process.env.AI_GATEWAY_API_KEY ??= "test-gateway-key";
process.env.RESEND_API_KEY ??= "test-resend-key";

mock.module("server-only", () => ({}));
mock.module("@/lib/mongodb", () => ({ connectDB: async () => {} }));
mock.module("@/models/LlmUsage", () => ({
  LlmUsage: { create: async () => ({}) },
}));

let localSpeechConfigured = false;
const realLlmService = await import("@/lib/llm-service");
mock.module("@/lib/llm-service", () => ({
  ...realLlmService,
  localSpeechAvailable: () => localSpeechConfigured,
}));

const { jarvisInstructions, jarvisVoiceEngine, jarvisVoiceFor } = await import(
  "./session"
);
type Options = Parameters<typeof jarvisInstructions>[0];

const NOW = "Sunday, 6 December 2026, 08:14";
const ZONE = "Europe/Copenhagen";

function options(overrides: Partial<Options> = {}): Options {
  return {
    now: NOW,
    timeZone: ZONE,
    connectorInstructions: [],
    unavailable: [],
    recap: null,
    ...overrides,
  };
}

function count(text: string, pattern: RegExp): number {
  const global = new RegExp(
    pattern.source,
    `${pattern.flags.replace("g", "")}g`,
  );
  return text.match(global)?.length ?? 0;
}

function newLines(text: string, baseline: string): string[] {
  const seen = new Set(baseline.split("\n"));
  return text
    .split("\n")
    .filter((line) => line.trim().length > 0 && !seen.has(line));
}

const NULLISH_TEXT = /\b(undefined|null|NaN)\b/;

describe("jarvisInstructions: persona and clock", () => {
  test("presents Jarvis as J.A.R.V.I.S. addressing him as sir", () => {
    const out = jarvisInstructions(options());
    expect(out).toContain("J.A.R.V.I.S.");
    expect(out).toMatch(/\bsir\b/);
  });

  test("states the given local time and time zone", () => {
    const out = jarvisInstructions(options());
    expect(out).toContain(NOW);
    expect(out).toContain(ZONE);
  });

  test("a plain talk session carries no nullish text", () => {
    expect(jarvisInstructions(options({ mode: "talk" }))).not.toMatch(
      NULLISH_TEXT,
    );
    expect(jarvisInstructions(options())).not.toMatch(NULLISH_TEXT);
  });
});

describe("jarvisInstructions: connectors", () => {
  test("includes every connector instruction it is given", () => {
    const out = jarvisInstructions(
      options({
        connectorInstructions: [
          "Use catalog_search before catalog_read for the zebra domain.",
          "Calendar dates are always in the owner's zone, quokka.",
        ],
      }),
    );
    expect(out).toContain(
      "Use catalog_search before catalog_read for the zebra domain.",
    );
    expect(out).toContain(
      "Calendar dates are always in the owner's zone, quokka.",
    );
  });

  test("names the unavailable connectors when there are any", () => {
    const out = jarvisInstructions(
      options({ unavailable: ["GitHub Zyx", "Linear Qwv"] }),
    );
    expect(out).toContain("GitHub Zyx");
    expect(out).toContain("Linear Qwv");
    const withoutAny = jarvisInstructions(options());
    expect(newLines(out, withoutAny).join("\n")).toMatch(
      /unavailable|unreachable|not available|offline|down/i,
    );
  });

  test("does not mention unavailability when no connector is unavailable", () => {
    const out = jarvisInstructions(options({ unavailable: [] }));
    expect(out).not.toMatch(/unavailable/i);
  });
});

describe("jarvisInstructions: recap", () => {
  test("includes the recap when one is passed", () => {
    const recapText =
      "user: set an alarm for seven\nassistant: Alarm set for 07:00, sir.";
    const out = jarvisInstructions(options({ recap: recapText }));
    expect(out).toContain("Alarm set for 07:00, sir.");
    expect(out).toContain("set an alarm for seven");
  });

  test("has no recap section when no recap is passed", () => {
    const withRecap = jarvisInstructions(
      options({ recap: "user: hello\nassistant: Good evening, sir." }),
    );
    const without = jarvisInstructions(options({ recap: null }));
    expect(without.length).toBeLessThan(withRecap.length);
    expect(newLines(without, withRecap)).toEqual([]);
    expect(without).not.toContain("Good evening, sir.");
  });
});

describe("jarvisInstructions: device context", () => {
  const full: JarvisDeviceContext = {
    location: {
      latitude: 41.1579,
      longitude: -8.6291,
      accuracy: 12,
      place: "Rua de Santa Catarina, Porto",
    },
    weather: "Light rain, 11°C, high 14°C",
    battery: { level: 0.42, charging: false },
    nowPlaying: "Daft Punk — Veridis Quo",
  };

  test("includes the place, weather, battery and now playing when all are present", () => {
    const out = jarvisInstructions(options({ device: full }));
    expect(out).toContain("Rua de Santa Catarina, Porto");
    expect(out).toContain("Light rain, 11°C, high 14°C");
    expect(out).toMatch(/\b42\s?%/);
    expect(out).toContain("Daft Punk — Veridis Quo");
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("adds nothing for battery, location or music when only weather is present", () => {
    const baseline = jarvisInstructions(options());
    const out = jarvisInstructions(
      options({ device: { weather: "Clear, 3°C" } }),
    );
    expect(out).toContain("Clear, 3°C");
    expect(count(out, /battery/i)).toBe(count(baseline, /battery/i));
    expect(count(out, /now playing|playing/i)).toBe(
      count(baseline, /now playing|playing/i),
    );
    expect(count(out, /\b(place|location|you are at|you're at)\b/i)).toBe(
      count(baseline, /\b(place|location|you are at|you're at)\b/i),
    );
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("adds nothing for weather when only battery is present", () => {
    const baseline = jarvisInstructions(options());
    const out = jarvisInstructions(
      options({ device: { battery: { level: 1, charging: true } } }),
    );
    expect(out).toMatch(/\b100\s?%/);
    expect(count(out, /weather/i)).toBe(count(baseline, /weather/i));
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("an empty device context adds nothing to the prompt", () => {
    const baseline = jarvisInstructions(options());
    const out = jarvisInstructions(options({ device: {} }));
    expect(newLines(out, baseline)).toEqual([]);
  });

  test("states the coordinates when the location has no place name", () => {
    const out = jarvisInstructions(
      options({
        device: { location: { latitude: 41.1579, longitude: -8.6291 } },
      }),
    );
    expect(out).toMatch(/41\.15/);
    expect(out).toMatch(/-8\.62/);
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("a battery at zero is still reported", () => {
    const out = jarvisInstructions(
      options({ device: { battery: { level: 0, charging: false } } }),
    );
    expect(out).toMatch(/\b0\s?%/);
  });
});

describe("jarvisInstructions: brief mode", () => {
  test("includes the brief text and tells Jarvis to open with Good morning", () => {
    const briefText =
      "Agenda: 09:30 Dentist appointment\nUnread mail: 23\nzebra-brief-marker";
    const out = jarvisInstructions(
      options({ mode: "brief", brief: briefText }),
    );
    expect(out).toContain("zebra-brief-marker");
    expect(out).toContain("09:30 Dentist appointment");
    expect(out).toContain("Good morning");
  });
});

describe("jarvisInstructions: alert mode", () => {
  const alert: JarvisAlert = {
    id: "675f0c1e2a9b4c0012ab34cd",
    kind: "resource_down",
    title: "pi-cloud-postgres is unreachable",
    body: "Health checks failing for 6 minutes",
    context: "Last good check 07:58 UTC; port 5433 refuses connections.",
    createdAt: "2026-12-06T08:04:00.000Z",
  };

  test("includes the alert's title, body and context", () => {
    const out = jarvisInstructions(options({ mode: "alert", alert }));
    expect(out).toContain("pi-cloud-postgres is unreachable");
    expect(out).toContain("Health checks failing for 6 minutes");
    expect(out).toContain(
      "Last good check 07:58 UTC; port 5433 refuses connections.",
    );
  });

  test("an alert without body or context carries no nullish text", () => {
    const out = jarvisInstructions(
      options({
        mode: "alert",
        alert: {
          id: "a1",
          kind: "backup_failed",
          title: "Nightly backup failed",
          createdAt: "2026-12-06T03:00:00.000Z",
        },
      }),
    );
    expect(out).toContain("Nightly backup failed");
    expect(out).not.toMatch(NULLISH_TEXT);
  });

  test("says the alert is missing when alert mode has none", () => {
    const talk = jarvisInstructions(options({ mode: "talk" }));
    const out = jarvisInstructions(options({ mode: "alert", alert: null }));
    const added = newLines(out, talk).join("\n");
    expect(added).toMatch(
      /missing|not found|could(n't| not) be (found|loaded)|no longer|gone|unknown|unavailable|expired/i,
    );
    expect(out).not.toMatch(NULLISH_TEXT);
  });
});

describe("jarvisInstructions: composite", () => {
  test("a reconnect in brief mode with device context and connectors carries all of it", () => {
    const out = jarvisInstructions({
      now: "Monday, 7 December 2026, 07:00",
      timeZone: "Europe/Lisbon",
      connectorInstructions: [
        "Prefer web_courses overview for semester questions.",
      ],
      unavailable: ["Notion Abc"],
      recap: "user: wake me at seven\nassistant: Very good, sir.",
      device: {
        location: {
          latitude: 38.7223,
          longitude: -9.1393,
          place: "Alfama, Lisboa",
        },
        weather: "Sunny, 15°C",
        battery: { level: 0.87, charging: true },
      },
      mode: "brief",
      brief: "Unread mail: 5\nquokka-brief",
    });
    for (const needle of [
      "J.A.R.V.I.S.",
      "Monday, 7 December 2026, 07:00",
      "Europe/Lisbon",
      "Prefer web_courses overview for semester questions.",
      "Notion Abc",
      "Very good, sir.",
      "Alfama, Lisboa",
      "Sunny, 15°C",
      "quokka-brief",
      "Good morning",
    ]) {
      expect(out).toContain(needle);
    }
    expect(out).toMatch(/\b87\s?%/);
    expect(out).not.toMatch(NULLISH_TEXT);
  });
});

describe("jarvisVoiceEngine", () => {
  const savedEngine = process.env.JARVIS_VOICE_ENGINE;

  afterEach(() => {
    if (savedEngine === undefined) delete process.env.JARVIS_VOICE_ENGINE;
    else process.env.JARVIS_VOICE_ENGINE = savedEngine;
    localSpeechConfigured = false;
  });

  test("JARVIS_VOICE_ENGINE=openai picks OpenAI even with the speech service configured", () => {
    process.env.JARVIS_VOICE_ENGINE = "openai";
    localSpeechConfigured = true;
    expect(jarvisVoiceEngine()).toBe("openai");
  });

  test("JARVIS_VOICE_ENGINE=local picks the speech service", () => {
    process.env.JARVIS_VOICE_ENGINE = "local";
    localSpeechConfigured = true;
    expect(jarvisVoiceEngine()).toBe("local");
  });

  test("JARVIS_VOICE_ENGINE=local wins even when the speech service is not configured", () => {
    process.env.JARVIS_VOICE_ENGINE = "local";
    localSpeechConfigured = false;
    expect(jarvisVoiceEngine()).toBe("local");
  });

  test("unset, it picks the speech service when it is configured", () => {
    delete process.env.JARVIS_VOICE_ENGINE;
    localSpeechConfigured = true;
    expect(jarvisVoiceEngine()).toBe("local");
  });

  test("unset, it falls back to OpenAI when the speech service is not configured", () => {
    delete process.env.JARVIS_VOICE_ENGINE;
    localSpeechConfigured = false;
    expect(jarvisVoiceEngine()).toBe("openai");
  });
});

describe("jarvisVoiceFor", () => {
  test.each([...JARVIS_LOCAL_VOICES])(
    "the local engine keeps the local voice %p",
    (voice) => {
      expect(jarvisVoiceFor("local", voice)).toBe(voice);
    },
  );

  test("the local engine replaces an OpenAI voice with bm_george", () => {
    expect(jarvisVoiceFor("local", "marin")).toBe("bm_george");
  });

  test("the local engine defaults to bm_george", () => {
    expect(jarvisVoiceFor("local", undefined)).toBe("bm_george");
  });

  test.each([...JARVIS_OPENAI_VOICES])(
    "the OpenAI engine keeps the OpenAI voice %p",
    (voice) => {
      expect(jarvisVoiceFor("openai", voice)).toBe(voice);
    },
  );

  test("the OpenAI engine replaces a local voice with cedar", () => {
    expect(jarvisVoiceFor("openai", "bm_lewis")).toBe("cedar");
  });

  test("the OpenAI engine defaults to cedar", () => {
    expect(jarvisVoiceFor("openai", undefined)).toBe("cedar");
  });
});
