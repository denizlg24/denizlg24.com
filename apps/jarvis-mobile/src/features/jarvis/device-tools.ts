import { JarvisNative } from "@modules/jarvis-native";
import {
  JARVIS_DEVICE_TOOLS,
  type JarvisDeviceToolName,
  type JarvisView,
} from "@repo/schemas";
import * as Clipboard from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import * as Linking from "expo-linking";
import * as Notifications from "expo-notifications";
import type { z } from "zod";
import { pinJarvisView } from "@/api/jarvis-views";
import {
  cancelPlaceReminder,
  getLocationNow,
  listPlaceReminders,
  remindAtPlace,
} from "@/features/location/places";
import {
  iosWeekday,
  localDayAt,
  parseClock,
  parseLocalDateTime,
} from "./local-time";
import { clearWakeup, getWakeup, setWakeup } from "./wakeup";

/** Notifications Jarvis schedules; the Hours and dashboard planners own other prefixes. */
export const JARVIS_NOTIFICATION_PREFIX = "jarvis.";

export interface DeviceToolContext {
  /** Called by `end_session`; the runtime hangs up once the reply is spoken. */
  hangUp: () => void;
  /** Apple Weather data was used; the screen must show its attribution link. */
  weatherShown: (legalUrl: string) => void;
  /** Puts a view on the screen, or takes it off with null. */
  showView: (view: JarvisView | null) => void;
  /** The view on screen now, if any. */
  currentView: () => JarvisView | null;
  /** Queues an image (a data URL) for the model to see before it continues. */
  attachImage: (dataUrl: string) => void;
}

function native() {
  if (!JarvisNative) throw new Error("The native module is not built in.");
  return JarvisNative;
}

type Runner = (raw: unknown, context: DeviceToolContext) => Promise<unknown>;

/** Pairs a handler with the schema the model was shown, so input is parsed and typed together. */
function define<S extends z.ZodType>(
  schema: S,
  handler: (input: z.infer<S>, context: DeviceToolContext) => Promise<unknown>,
): Runner {
  return (raw, context) => handler(schema.parse(raw), context);
}

const handlers: { [N in JarvisDeviceToolName]: Runner } = {
  set_alarm: define(JARVIS_DEVICE_TOOLS.set_alarm.input, async (input) => {
    const clock = parseClock(input.time);
    if (!clock) throw new Error(`Not a time: ${input.time}`);
    let dateIso: string | null = null;
    if (input.date && !input.weekdays?.length) {
      const at = localDayAt(input.date, input.time);
      if (!at) throw new Error(`Not a date: ${input.date}`);
      if (at.getTime() <= Date.now()) throw new Error("That time has passed.");
      dateIso = at.toISOString();
    }
    return native().setAlarm(
      clock.hour,
      clock.minute,
      dateIso,
      input.weekdays ?? [],
      input.label ?? "Alarm",
    );
  }),
  start_timer: define(JARVIS_DEVICE_TOOLS.start_timer.input, async (input) => {
    return native().startTimer(input.seconds, input.label ?? "Timer");
  }),
  list_alarms: define(JARVIS_DEVICE_TOOLS.list_alarms.input, async () => {
    return { alarms: native().listAlarms() };
  }),
  cancel_alarm: define(
    JARVIS_DEVICE_TOOLS.cancel_alarm.input,
    async (input) => {
      native().cancelAlarm(input.id);
      return { cancelled: input.id };
    },
  ),
  schedule_notification: define(
    JARVIS_DEVICE_TOOLS.schedule_notification.input,
    async (input) => {
      const permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) {
        const asked = await Notifications.requestPermissionsAsync();
        if (!asked.granted)
          throw new Error("Notifications are off for Jarvis.");
      }
      let trigger: Notifications.NotificationTriggerInput;
      let when: string;
      if (input.at) {
        const at = parseLocalDateTime(input.at);
        if (!at) throw new Error(`Not a date-time: ${input.at}`);
        const repeat = input.repeat ?? "none";
        if (repeat === "daily") {
          trigger = {
            type: Notifications.SchedulableTriggerInputTypes.DAILY,
            hour: at.getHours(),
            minute: at.getMinutes(),
          };
          when = `daily at ${input.at.slice(11, 16)}`;
        } else if (repeat === "weekly") {
          trigger = {
            type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
            weekday: iosWeekday(at),
            hour: at.getHours(),
            minute: at.getMinutes(),
          };
          when = `weekly from ${input.at}`;
        } else {
          if (at.getTime() <= Date.now())
            throw new Error("That time has passed.");
          trigger = {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: at,
          };
          when = input.at;
        }
      } else if (input.in_seconds) {
        trigger = {
          type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
          seconds: input.in_seconds,
        };
        when = new Date(Date.now() + input.in_seconds * 1000).toISOString();
      } else {
        throw new Error("Give at or in_seconds.");
      }
      const id = `${JARVIS_NOTIFICATION_PREFIX}${randomUUID()}`;
      await Notifications.scheduleNotificationAsync({
        identifier: id,
        content: {
          title: input.title,
          ...(input.body ? { body: input.body } : {}),
          sound: "default",
          interruptionLevel: input.time_sensitive ? "timeSensitive" : "active",
          data: { kind: "jarvis" },
        },
        trigger,
      });
      return { id, when };
    },
  ),
  list_notifications: define(
    JARVIS_DEVICE_TOOLS.list_notifications.input,
    async () => {
      const scheduled = await Notifications.getAllScheduledNotificationsAsync();
      return {
        notifications: scheduled
          .filter((row) =>
            row.identifier.startsWith(JARVIS_NOTIFICATION_PREFIX),
          )
          .map((row) => ({
            id: row.identifier,
            title: row.content.title,
            body: row.content.body,
            trigger: row.trigger,
          })),
      };
    },
  ),
  cancel_notification: define(
    JARVIS_DEVICE_TOOLS.cancel_notification.input,
    async (input) => {
      await Notifications.cancelScheduledNotificationAsync(input.id);
      return { cancelled: input.id };
    },
  ),
  add_reminder: define(
    JARVIS_DEVICE_TOOLS.add_reminder.input,
    async (input) => {
      let dueIso: string | null = null;
      if (input.due) {
        const due = parseLocalDateTime(input.due);
        if (!due) throw new Error(`Not a date-time: ${input.due}`);
        dueIso = due.toISOString();
      }
      return native().addReminder(
        input.title,
        input.notes ?? null,
        dueIso,
        input.list ?? null,
        input.priority ?? null,
      );
    },
  ),
  list_reminders: define(
    JARVIS_DEVICE_TOOLS.list_reminders.input,
    async (input) => {
      return {
        reminders: await native().listReminders(
          input.list ?? null,
          input.limit ?? 25,
        ),
      };
    },
  ),
  complete_reminder: define(
    JARVIS_DEVICE_TOOLS.complete_reminder.input,
    async (input) => {
      return native().completeReminder(input.id);
    },
  ),
  play_music: define(JARVIS_DEVICE_TOOLS.play_music.input, async (input) => {
    return native().playMusic(
      input.query,
      input.kind ?? null,
      input.shuffle ?? false,
    );
  }),
  music_control: define(
    JARVIS_DEVICE_TOOLS.music_control.input,
    async (input) => {
      return native().musicControl(input.action);
    },
  ),
  open_url: define(JARVIS_DEVICE_TOOLS.open_url.input, async (input) => {
    await Linking.openURL(input.url);
    return { opened: input.url };
  }),
  run_shortcut: define(
    JARVIS_DEVICE_TOOLS.run_shortcut.input,
    async (input) => {
      const query = new URLSearchParams({ name: input.name });
      if (input.input) {
        query.set("input", "text");
        query.set("text", input.input);
      }
      await Linking.openURL(`shortcuts://run-shortcut?${query.toString()}`);
      return { started: input.name };
    },
  ),
  set_clipboard: define(
    JARVIS_DEVICE_TOOLS.set_clipboard.input,
    async (input) => {
      await Clipboard.setStringAsync(input.text);
      return { copied: input.text.length };
    },
  ),
  get_weather: define(
    JARVIS_DEVICE_TOOLS.get_weather.input,
    async (input, context) => {
      const forecast = await native().weather(
        input.place ?? null,
        input.days ?? 3,
      );
      if (typeof forecast.attribution === "string") {
        context.weatherShown(forecast.attribution);
      }
      return forecast;
    },
  ),
  device_status: define(JARVIS_DEVICE_TOOLS.device_status.input, async () => {
    const status = JarvisNative ? await JarvisNative.deviceStatus() : {};
    return {
      ...status,
      localTime: new Date().toString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }),
  show_view: define(
    JARVIS_DEVICE_TOOLS.show_view.input,
    async (input, context) => {
      context.showView(input);
      return { shown: input.title };
    },
  ),
  dismiss_view: define(
    JARVIS_DEVICE_TOOLS.dismiss_view.input,
    async (_input, context) => {
      context.showView(null);
      return { dismissed: true };
    },
  ),
  pin_view: define(
    JARVIS_DEVICE_TOOLS.pin_view.input,
    async (_input, context) => {
      const view = context.currentView();
      if (!view) throw new Error("Nothing is on screen to pin.");
      const pinned = await pinJarvisView(view);
      return { pinned: pinned.view.title, id: pinned.id };
    },
  ),
  set_wakeup: define(JARVIS_DEVICE_TOOLS.set_wakeup.input, async (input) =>
    setWakeup(input),
  ),
  get_wakeup: define(JARVIS_DEVICE_TOOLS.get_wakeup.input, async () =>
    getWakeup(),
  ),
  cancel_wakeup: define(JARVIS_DEVICE_TOOLS.cancel_wakeup.input, async () => ({
    cancelled: clearWakeup(),
  })),
  look: define(JARVIS_DEVICE_TOOLS.look.input, async (input, context) => {
    const image =
      input.source === "camera"
        ? await native().lookCamera()
        : await native().lookLibrary(input.source === "screenshot");
    context.attachImage(`data:image/jpeg;base64,${image.base64}`);
    return {
      attached: input.source,
      width: image.width,
      height: image.height,
      ...(image.takenAt ? { takenAt: image.takenAt } : {}),
      note: "The image is attached to the conversation right after this result.",
    };
  }),
  get_location: define(JARVIS_DEVICE_TOOLS.get_location.input, async () =>
    getLocationNow(),
  ),
  remind_at_place: define(
    JARVIS_DEVICE_TOOLS.remind_at_place.input,
    async (input) => remindAtPlace(input),
  ),
  list_place_reminders: define(
    JARVIS_DEVICE_TOOLS.list_place_reminders.input,
    async () => listPlaceReminders(),
  ),
  cancel_place_reminder: define(
    JARVIS_DEVICE_TOOLS.cancel_place_reminder.input,
    async (input) => cancelPlaceReminder(input.id),
  ),
  end_session: define(
    JARVIS_DEVICE_TOOLS.end_session.input,
    async (_input, context) => {
      context.hangUp();
      return { ok: true };
    },
  ),
};

/** Runs one device tool; the result or the error as the text the model reads. */
export async function runDeviceTool(
  name: JarvisDeviceToolName,
  rawArguments: string,
  context: DeviceToolContext,
): Promise<string> {
  try {
    const raw: unknown = rawArguments.trim() ? JSON.parse(rawArguments) : {};
    const result = await handlers[name](raw, context);
    return JSON.stringify(result ?? { ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Error: ${message}`;
  }
}
