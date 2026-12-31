import { z } from "zod";
import { listDocuments } from "../../store";
import { cached } from "../cache";
import { economicWeek } from "../calendar/finviz";
import { type Release, releasesSchema } from "../calendar/types";
import type { AltResult } from "../types";

/**
 * Every US release with its consensus, built from the calendar weeks the relay
 * has already stored. Finviz serves weeks from January 2021 on.
 */
const FIRST_WEEK = "2021-01-04";
const DAY = 86_400_000;
const WEEKS_PER_RUN = 40;
const PAUSE_MS = 1_500;

const scale: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };

/** "-$105B", "1.191M", "3.5%" and "81Bcf" as plain numbers. */
export function figure(text: string | null): number | null {
  const match = text
    ?.replaceAll(",", "")
    .match(/^\s*(-?)\s*\$?\s*(-?\d*\.?\d+)\s*([KMBT])?/i);
  if (!match) return null;
  const value = Number(match[2]) * (scale[(match[3] ?? "").toUpperCase()] ?? 1);
  return match[1] ? -value : value;
}

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "Oct" on a release from November 2026 is 2026-10-01; null for weekly and quarterly periods. */
export function periodStart(period: string | null, released: string) {
  const index = months.indexOf(period?.trim().slice(0, 3) ?? "");
  if (index < 0) return null;
  const year = Number(released.slice(0, 4));
  const month = Number(released.slice(5, 7)) - 1;
  return `${index > month ? year - 1 : year}-${String(index + 1).padStart(2, "0")}-01`;
}

const reading = z.object({
  id: z.number(),
  event: z.string(),
  released: z.string(),
  period: z.string().nullable(),
  actual: z.number(),
  forecast: z.number().nullable(),
  previous: z.number().nullable(),
  importance: z.number(),
  higherIsBetter: z.boolean().nullable(),
});
export type Reading = z.infer<typeof reading>;

export function readingOf(release: Release): Reading | null {
  const actual = figure(release.actual);
  if (actual === null) return null;
  const released = release.date.slice(0, 10);
  return {
    id: release.id,
    event: release.event.replace("Non-Manufacturing", "Services"),
    released,
    period: periodStart(release.period, released),
    actual,
    forecast: figure(release.forecast),
    previous: figure(release.previous),
    importance: release.importance,
    higherIsBetter: release.higherIsBetter,
  };
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Mondays whose stored copy is missing or was read before the week had settled. */
export function weeksToRead(stored: Map<string, number>, now: number) {
  const weeks: string[] = [];
  for (let at = Date.parse(FIRST_WEEK); at <= now; at += 7 * DAY) {
    const read = stored.get(isoDay(at));
    if (read === undefined || read < at + 8 * DAY) weeks.push(isoDay(at));
  }
  return weeks.reverse();
}

const storedWeeks = () => listDocuments("finviz.economic", "");

export async function warmCalendar() {
  const stored = new Map(
    (await storedWeeks()).map((doc) => [doc.key, doc.fetchedAt]),
  );
  for (const week of weeksToRead(stored, Date.now()).slice(0, WEEKS_PER_RUN)) {
    await economicWeek(week);
    await Bun.sleep(PAUSE_MS);
  }
}

export async function readings(): Promise<AltResult<Reading[]>> {
  const { value, fetchedAt, stale } = await cached({
    source: "macro.readings",
    key: "us",
    ttlMs: 15 * 60_000,
    versions: false,
    schema: z.array(reading),
    load: async () => {
      await economicWeek(
        isoDay(Date.now() - ((new Date().getUTCDay() + 6) % 7) * DAY),
      ).catch(() => null);
      const latest = new Map<number, Reading>();
      const weeks = await storedWeeks();
      for (const doc of weeks.sort((a, b) => a.fetchedAt - b.fetchedAt)) {
        const parsed = releasesSchema.safeParse(doc.value);
        for (const release of parsed.data?.releases ?? []) {
          const row = readingOf(release);
          if (row) latest.set(row.id, row);
        }
      }
      return [...latest.values()].sort((a, b) =>
        a.released.localeCompare(b.released),
      );
    },
  });
  return {
    data: value,
    source: "Finviz economic calendar",
    asOf: value.at(-1)?.released ?? null,
    fetchedAt,
    stale,
  };
}
