import { JarvisNative } from "@modules/jarvis-native";
import {
  type DashboardLocalNotificationSettings,
  type DashboardNotificationPrefs,
  dashboardLocalNotificationSettingsSchema,
  dashboardNotificationPrefsSchema,
  jarvisEagernessSchema,
  jarvisVoiceSchema,
} from "@repo/schemas";
import { useSyncExternalStore } from "react";
import { z } from "zod";

const settingsSchema = z.object({
  notifications: dashboardNotificationPrefsSchema.default({}),
  local: dashboardLocalNotificationSettingsSchema.default({
    eventLeadMinutes: 10,
    classLeadMinutes: 10,
  }),
  jarvis: z
    .object({
      voice: jarvisVoiceSchema.default("marin"),
      eagerness: jarvisEagernessSchema.default("auto"),
      wakeSong: z
        .object({
          query: z.string().min(1).max(200),
          kind: z.enum(["song", "album", "playlist", "artist"]).optional(),
        })
        .nullable()
        .optional(),
      wakeMusicSeconds: z.number().int().min(0).max(900).optional(),
    })
    .default({ voice: "marin", eagerness: "auto" }),
  handledAlerts: z.array(z.string()).default([]),
});
const HANDLED_ALERTS_MAX = 50;
export type Settings = z.infer<typeof settingsSchema>;

function read(): Settings {
  const raw = JarvisNative?.getSettings() ?? null;
  try {
    return settingsSchema.parse(raw ? JSON.parse(raw) : {});
  } catch {
    return settingsSchema.parse({});
  }
}

let current: Settings = read();
const listeners = new Set<() => void>();

export function getSettings() {
  return current;
}

function write(next: Settings) {
  current = next;
  JarvisNative?.setSettings(JSON.stringify(next));
  for (const listener of listeners) listener();
}

export function isAlertHandled(alertId: string) {
  return current.handledAlerts.includes(alertId);
}

export function markAlertHandled(alertId: string) {
  const rest = current.handledAlerts.filter((id) => id !== alertId);
  write({
    ...current,
    handledAlerts: [...rest, alertId].slice(-HANDLED_ALERTS_MAX),
  });
}

export function setNotificationPrefs(prefs: DashboardNotificationPrefs) {
  write({ ...current, notifications: prefs });
}

export function setLocalSettings(local: DashboardLocalNotificationSettings) {
  write({ ...current, local });
}

export function setJarvisPrefs(jarvis: Settings["jarvis"]) {
  write({ ...current, jarvis });
}

export function useSettings() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getSettings);
}
