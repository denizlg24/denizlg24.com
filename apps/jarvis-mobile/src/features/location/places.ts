import {
  JarvisNative,
  type LocationAccess,
  type NativePlaceReminder,
} from "@modules/jarvis-native";
import type { JarvisDeviceToolInput } from "@repo/schemas";
import { randomUUID } from "expo-crypto";
import * as Notifications from "expo-notifications";
import { z } from "zod";
import { isHere } from "./place-text";

const storedRemindersSchema = z.array(
  z.object({
    id: z.string(),
    place: z.string(),
    on: z.enum(["arrive", "leave"]),
    message: z.string(),
    radius: z.number(),
    repeats: z.boolean(),
  }),
);

const DEFAULT_RADIUS_M = 200;
const CURRENT_FIX_TIMEOUT_MS = 8_000;

function native() {
  if (!JarvisNative) throw new Error("The native module is not built in.");
  return JarvisNative;
}

async function ensureAccess(always: boolean): Promise<LocationAccess> {
  let access = native().locationStatus();
  if (access === "notDetermined")
    access = await native().requestLocation(false);
  if (access === "denied" || access === "notDetermined") {
    throw new Error("Location is off for Jarvis in Settings.");
  }
  if (always && access !== "always")
    access = await native().requestLocation(true);
  return access;
}

export async function getLocationNow() {
  const access = await ensureAccess(false);
  const fix = await native().currentLocation(CURRENT_FIX_TIMEOUT_MS);
  if (!fix) throw new Error("No location fix yet; try again in a moment.");
  return { ...fix, access };
}

async function ensureNotifications() {
  const permission = await Notifications.getPermissionsAsync();
  if (permission.granted) return;
  const asked = await Notifications.requestPermissionsAsync();
  if (!asked.granted) throw new Error("Notifications are off for Jarvis.");
}

export async function remindAtPlace(
  input: JarvisDeviceToolInput<"remind_at_place">,
) {
  if (isHere(input.place) && input.on === "arrive") {
    throw new Error(
      "He is already here, so an arrival reminder would never fire. Offer a leave reminder or another place.",
    );
  }
  await ensureNotifications();
  const access = await ensureAccess(true);
  let point: { latitude: number; longitude: number; name: string };
  if (isHere(input.place)) {
    const fix = await native().currentLocation(CURRENT_FIX_TIMEOUT_MS);
    if (!fix) throw new Error("No location fix yet; try again in a moment.");
    point = {
      latitude: fix.latitude,
      longitude: fix.longitude,
      name: fix.place ?? "here",
    };
  } else {
    const found = await native().geocodePlace(input.place);
    if (!found) throw new Error(`Could not find "${input.place}".`);
    point = found;
  }
  const reminder: NativePlaceReminder = {
    id: randomUUID(),
    place: point.name,
    latitude: point.latitude,
    longitude: point.longitude,
    radius: input.radius_m ?? DEFAULT_RADIUS_M,
    on: input.on,
    message: input.message,
    repeats: input.repeat ?? false,
    createdAt: new Date().toISOString(),
  };
  await native().addPlaceReminder(JSON.stringify(reminder));
  return {
    id: reminder.id,
    place: reminder.place,
    on: reminder.on,
    radius_m: reminder.radius,
    repeat: reminder.repeats,
    ...(access === "always"
      ? {}
      : {
          warning:
            "Location is not set to Always, so this only fires while Jarvis is open. Tell him to set Location to Always for Jarvis in Settings.",
        }),
  };
}

export async function listPlaceReminders() {
  const raw = await native().listPlaceReminders();
  const reminders = storedRemindersSchema.parse(JSON.parse(raw));
  return {
    reminders: reminders.map((reminder) => ({
      id: reminder.id,
      place: reminder.place,
      on: reminder.on,
      message: reminder.message,
      radius_m: reminder.radius,
      repeat: reminder.repeats,
    })),
  };
}

export async function cancelPlaceReminder(id: string) {
  if (!(await native().cancelPlaceReminder(id))) {
    throw new Error(`No place reminder ${id}.`);
  }
  return { cancelled: id };
}
