import { z } from "zod";

/**
 * Jarvis, the iPhone app's realtime voice agent. Web mints the realtime
 * session and runs every server tool (the MCP surface, the sandbox, memory,
 * the background agent); the phone runs the device tools below itself and
 * speaks to the model directly over the realtime socket.
 */

export const JARVIS_VOICES = [
  "marin",
  "cedar",
  "alloy",
  "ash",
  "ballad",
  "coral",
  "echo",
  "sage",
  "shimmer",
  "verse",
] as const;
export const jarvisVoiceSchema = z.enum(JARVIS_VOICES);
export type JarvisVoice = z.infer<typeof jarvisVoiceSchema>;

export const jarvisEagernessSchema = z.enum(["low", "medium", "high", "auto"]);
export type JarvisEagerness = z.infer<typeof jarvisEagernessSchema>;

export const jarvisSessionRequestSchema = z.object({
  /** IANA zone of the phone, so "at seven" means seven where he is. */
  timeZone: z.string().trim().min(1).max(64),
  locale: z.string().trim().max(35).optional(),
  voice: jarvisVoiceSchema.optional(),
  eagerness: jarvisEagernessSchema.optional(),
  /** Continue a Jarvis conversation instead of starting a new one. */
  conversationId: z.string().trim().min(1).max(64).optional(),
});
export type JarvisSessionRequest = z.infer<typeof jarvisSessionRequestSchema>;

export const jarvisSessionResponseSchema = z.object({
  /** Ephemeral `ek_…` key; opens the socket, never the API. */
  clientSecret: z.string(),
  expiresAt: z.string(),
  /** `wss://…/v1/realtime?model=…`. */
  url: z.string(),
  model: z.string(),
  conversationId: z.string(),
  /** Every tool the session declares the server runs; the rest are the phone's. */
  serverTools: z.array(z.string()),
});
export type JarvisSessionResponse = z.infer<typeof jarvisSessionResponseSchema>;

export const jarvisToolCallSchema = z.object({
  conversationId: z.string().trim().min(1).max(64),
  callId: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(128),
  /** The model's JSON arguments, verbatim. */
  arguments: z.string().max(200_000),
});
export type JarvisToolCall = z.infer<typeof jarvisToolCallSchema>;

export const jarvisToolResultSchema = z.object({
  /** What the model reads as `function_call_output`; errors are text too. */
  output: z.string(),
  ok: z.boolean(),
});
export type JarvisToolResult = z.infer<typeof jarvisToolResultSchema>;

export const jarvisTurnSchema = z.object({
  id: z.string().trim().min(1).max(200),
  role: z.enum(["user", "assistant"]),
  text: z.string().max(32_000),
  at: z.iso.datetime(),
});
export type JarvisTurn = z.infer<typeof jarvisTurnSchema>;

/** The whole transcript so far; the server stores it as the conversation. */
export const jarvisTranscriptSchema = z.object({
  turns: z.array(jarvisTurnSchema).max(2_000),
});
export type JarvisTranscript = z.infer<typeof jarvisTranscriptSchema>;

/** `response.done`'s usage, as the realtime API reports it. */
export const jarvisUsageSchema = z.object({
  model: z.string().trim().min(1).max(100),
  conversationId: z.string().trim().min(1).max(64).optional(),
  usage: z.object({
    input_tokens: z.number().int().nonnegative().default(0),
    output_tokens: z.number().int().nonnegative().default(0),
    input_token_details: z
      .object({
        audio_tokens: z.number().int().nonnegative().default(0),
        text_tokens: z.number().int().nonnegative().default(0),
        cached_tokens: z.number().int().nonnegative().default(0),
      })
      .partial()
      .optional(),
    output_token_details: z
      .object({
        audio_tokens: z.number().int().nonnegative().default(0),
        text_tokens: z.number().int().nonnegative().default(0),
      })
      .partial()
      .optional(),
  }),
});
export type JarvisUsage = z.infer<typeof jarvisUsageSchema>;

// ── Device tools ────────────────────────────────────────────────────────────
// Declared to the model by the server, executed by the phone. Arguments are
// parsed on the phone with the same schema the model was shown.

const WEEKDAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export const jarvisWeekdaySchema = z.enum(WEEKDAYS);
export type JarvisWeekday = z.infer<typeof jarvisWeekdaySchema>;

const clockTime = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe("Local wall-clock time, 24-hour HH:mm.");
const localDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("Local date, YYYY-MM-DD. Omit for the next occurrence of time.");
const localDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/)
  .describe("Local date and time, YYYY-MM-DDTHH:mm, in the phone's zone.");

export const JARVIS_DEVICE_TOOLS = {
  set_alarm: {
    description:
      "Set a real iPhone alarm (AlarmKit: rings through silent mode and Focus). One-off at a time, optionally on a date, or repeating on weekdays.",
    input: z.object({
      time: clockTime,
      date: localDay.optional(),
      weekdays: z
        .array(jarvisWeekdaySchema)
        .max(7)
        .optional()
        .describe("Repeat on these days. Excludes date."),
      label: z.string().max(60).optional(),
    }),
  },
  start_timer: {
    description:
      "Start a countdown timer that rings when done (AlarmKit, shown on the Lock Screen).",
    input: z.object({
      seconds: z.number().int().min(1).max(86_400),
      label: z.string().max(60).optional(),
    }),
  },
  list_alarms: {
    description: "List the alarms and timers Jarvis has set, with their ids.",
    input: z.object({}),
  },
  cancel_alarm: {
    description: "Cancel an alarm or timer by id (from list_alarms).",
    input: z.object({ id: z.string().min(1) }),
  },
  schedule_notification: {
    description:
      "Schedule a local push notification on this phone: at a local date-time, or after a number of seconds. Use for 'remind me in 20 minutes' style nudges.",
    input: z.object({
      title: z.string().min(1).max(120),
      body: z.string().max(400).optional(),
      at: localDateTime.optional(),
      in_seconds: z.number().int().min(1).max(31_536_000).optional(),
      repeat: z
        .enum(["none", "daily", "weekly"])
        .optional()
        .describe("Repeat at the same local time; needs at."),
      time_sensitive: z
        .boolean()
        .optional()
        .describe("Break through Focus. Only for things that matter now."),
    }),
  },
  list_notifications: {
    description: "List pending notifications Jarvis scheduled, with ids.",
    input: z.object({}),
  },
  cancel_notification: {
    description: "Cancel a scheduled notification by id.",
    input: z.object({ id: z.string().min(1) }),
  },
  add_reminder: {
    description:
      "Add an item to Apple Reminders, optionally due at a local date-time (which also alerts then).",
    input: z.object({
      title: z.string().min(1).max(200),
      notes: z.string().max(2_000).optional(),
      due: localDateTime.optional(),
      list: z
        .string()
        .max(100)
        .optional()
        .describe("Reminders list name; the default list when omitted."),
      priority: z.enum(["none", "low", "medium", "high"]).optional(),
    }),
  },
  list_reminders: {
    description: "List open Apple Reminders (title, due, list, id).",
    input: z.object({
      list: z.string().max(100).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
  },
  complete_reminder: {
    description: "Mark an Apple Reminder done by id.",
    input: z.object({ id: z.string().min(1) }),
  },
  play_music: {
    description:
      "Search Apple Music and play the best match in the Music app: a song, album, playlist or artist.",
    input: z.object({
      query: z.string().min(1).max(200),
      kind: z.enum(["song", "album", "playlist", "artist"]).optional(),
      shuffle: z.boolean().optional(),
    }),
  },
  music_control: {
    description: "Control or read the Music app's playback.",
    input: z.object({
      action: z.enum([
        "pause",
        "resume",
        "next",
        "previous",
        "now_playing",
        "restart",
      ]),
    }),
  },
  open_url: {
    description:
      "Open a URL on the phone: a web page, or an app's URL scheme (maps://, tel:, sms:, shortcuts://).",
    input: z.object({ url: z.string().min(1).max(2_000) }),
  },
  run_shortcut: {
    description: "Run one of his Apple Shortcuts by name.",
    input: z.object({
      name: z.string().min(1).max(200),
      input: z.string().max(2_000).optional(),
    }),
  },
  set_clipboard: {
    description: "Copy text to the phone's clipboard.",
    input: z.object({ text: z.string().max(20_000) }),
  },
  get_weather: {
    description:
      "Apple Weather: now, the next 12 hours and the daily forecast, for a named place or (omitted) where the phone is.",
    input: z.object({
      place: z
        .string()
        .max(120)
        .optional()
        .describe("City or address; omit for the current location."),
      days: z.number().int().min(1).max(10).optional(),
    }),
  },
  device_status: {
    description:
      "The phone's local time, zone, battery level and charging state, and what is playing.",
    input: z.object({}),
  },
  end_session: {
    description:
      "Hang up: end this voice session after your final sentence. Use when he says goodbye or is done.",
    input: z.object({}),
  },
} as const satisfies Record<
  string,
  { description: string; input: z.ZodObject }
>;

export type JarvisDeviceToolName = keyof typeof JARVIS_DEVICE_TOOLS;
export const JARVIS_DEVICE_TOOL_NAMES = Object.keys(
  JARVIS_DEVICE_TOOLS,
) as JarvisDeviceToolName[];

export function isJarvisDeviceTool(name: string): name is JarvisDeviceToolName {
  return Object.hasOwn(JARVIS_DEVICE_TOOLS, name);
}

export type JarvisDeviceToolInput<N extends JarvisDeviceToolName> = z.infer<
  (typeof JARVIS_DEVICE_TOOLS)[N]["input"]
>;

/** The server tool that hands a job to the full in-app agent. */
export const JARVIS_DELEGATE_TOOL = "delegate_to_agent";
