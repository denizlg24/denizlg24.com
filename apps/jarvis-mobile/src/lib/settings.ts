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
    })
    .default({ voice: "marin", eagerness: "auto" }),
});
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
