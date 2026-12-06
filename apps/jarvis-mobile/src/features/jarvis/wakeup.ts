import { JarvisNative } from "@modules/jarvis-native";
import type { JarvisDeviceToolInput } from "@repo/schemas";
import { getSettings } from "@/lib/settings";
import {
  backupAlarmAt,
  type Wakeup,
  wakeInstant,
  wakeSchema,
} from "./wake-time";

const BACKUP_LABEL = "Wake up";

export const DEFAULT_MUSIC_SECONDS = 60;
function native() {
  if (!JarvisNative) throw new Error("The native module is not built in.");
  return JarvisNative;
}

export function readWakeup(): Wakeup | null {
  const raw = JarvisNative?.bedsideState() ?? null;
  if (!raw) return null;
  try {
    return wakeSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

function cancelBackup(wake: Wakeup) {
  if (!wake.alarmId) return;
  try {
    native().cancelAlarm(wake.alarmId);
  } catch {
    // Already rang, or the user dismissed it.
  }
}

export function clearWakeup(): boolean {
  const wake = readWakeup();
  if (wake) cancelBackup(wake);
  JarvisNative?.bedsideClear();
  return wake !== null;
}

function describe(wake: Wakeup) {
  const fireAt = new Date(wake.fireAt);
  return {
    wakeAt: fireAt.toString(),
    song: wake.song ?? "chime (no wake song set)",
    musicSeconds: wake.musicSeconds,
    ...(wake.alarmId ? { backupAlarm: true } : { backupAlarm: false }),
  };
}

export async function setWakeup(
  input: JarvisDeviceToolInput<"set_wakeup">,
  now = new Date(),
) {
  const fireAt = wakeInstant(input.time, input.date, now);
  if (!fireAt) {
    throw new Error(
      input.date
        ? `${input.date} ${input.time} is not a future time.`
        : `Not a time: ${input.time}`,
    );
  }
  const prefs = getSettings().jarvis;
  const song = input.song ?? prefs.wakeSong ?? null;
  const musicSeconds =
    input.music_seconds ?? prefs.wakeMusicSeconds ?? DEFAULT_MUSIC_SECONDS;
  clearWakeup();

  const backupAt = backupAlarmAt(fireAt, musicSeconds);
  let alarmId: string | null = null;
  let backupError: string | null = null;
  try {
    const alarm = await native().setWakeBackup(
      backupAt.toISOString(),
      BACKUP_LABEL,
    );
    alarmId = typeof alarm.id === "string" ? alarm.id : null;
  } catch (error) {
    backupError = error instanceof Error ? error.message : String(error);
  }

  const wake: Wakeup = {
    fireAt: fireAt.toISOString(),
    song,
    musicSeconds,
    alarmId,
    backupAt: backupAt.toISOString(),
  };
  native().bedsideArm(JSON.stringify(wake));
  return {
    ...describe(wake),
    backupAlarmAt: backupAt.toString(),
    ...(backupError ? { backupError } : {}),
    note: [
      "Tell him to leave Jarvis open in the background and not force-quit it, keep the phone charging, and keep the ringer volume up: the phone may be locked and the app in the background, but it must not be swiped away. If it is closed, a notification warns him right away.",
      alarmId
        ? `A real alarm rings at ${backupAt.toString()} as a backup if the phone could not wake him; its second button opens the brief.`
        : `No backup alarm exists (${backupError ?? "unavailable"}); say so.`,
    ].join(" "),
  };
}

export function getWakeup() {
  const wake = readWakeup();
  if (!wake) return { wakeup: null };
  return { wakeup: describe(wake), fired: wake.firedAt ?? null };
}

/**
 * A brief is connecting: the song stops (Jarvis ducks nothing, so the
 * words are clear from the first syllable), the chime and keep-alive end,
 * and the backup alarm is cancelled. A wake-up that has not fired yet is
 * left alone, so opening a brief by hand at noon does not cancel tomorrow's.
 */
export async function finishWakeup() {
  const wake = readWakeup();
  if (!wake?.firedAt || !JarvisNative) return;
  await JarvisNative.musicControl("pause").catch(() => undefined);
  cancelBackup(wake);
  JarvisNative.bedsideClear();
}
