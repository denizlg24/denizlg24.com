import { z } from "zod";
import { localDayAt, parseClock } from "./local-time";

/** The backup alarm never rings under the song or the start of the brief. */
const BACKUP_MIN_DELAY_MS = 3 * 60_000;
const BACKUP_AFTER_MUSIC_MS = 2 * 60_000;
/** A brief the phone missed is still worth giving this long after it was due. */
const BRIEF_STALE_MS = 15 * 60_000;

export const wakeSchema = z.object({
  fireAt: z.iso.datetime({ offset: true }),
  song: z.object({ query: z.string(), kind: z.string().optional() }).nullish(),
  musicSeconds: z.number(),
  alarmId: z.string().nullish(),
  backupAt: z.string().nullish(),
  firedAt: z.string().nullish(),
});
export type Wakeup = z.infer<typeof wakeSchema>;

/**
 * The instant of the next `HH:mm` after `now`, or of `time` on `date` when
 * given. Null when the clock or date is malformed or that instant is not in
 * the future.
 */
export function wakeInstant(
  time: string,
  date: string | undefined,
  now: Date,
): Date | null {
  const clock = parseClock(time);
  if (!clock) return null;
  if (date) {
    const at = localDayAt(date, time);
    return at && at.getTime() > now.getTime() ? at : null;
  }
  const at = new Date(now);
  at.setHours(clock.hour, clock.minute, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

export function backupAlarmAt(fireAt: Date, musicSeconds: number): Date {
  const delay = Math.max(
    BACKUP_MIN_DELAY_MS,
    musicSeconds * 1000 + BACKUP_AFTER_MUSIC_MS,
  );
  return new Date(fireAt.getTime() + delay);
}

/** The wake-up fired, its song has had its seconds, and no brief followed. */
export function wakeBriefDue(wake: Wakeup, now: Date): boolean {
  if (!wake.firedAt) return false;
  const fired = new Date(wake.firedAt).getTime();
  if (Number.isNaN(fired)) return false;
  const due = fired + wake.musicSeconds * 1000;
  return now.getTime() >= due && now.getTime() < due + BRIEF_STALE_MS;
}
