import "server-only";

import {
  matchSchema,
  type SportsMatch,
  scheduleSchema,
} from "@repo/schemas/stream/sports";
import { z } from "zod";

import { sampleSchedule } from "./sample";
import { getAvailableStreams } from "./source";

const FRESH = 30_000;
const KEEP = 10 * 60_000;

/** One malformed match must not take the rest of the schedule with it. */
const envelopeSchema = scheduleSchema.extend({
  matches: z.array(z.unknown()),
});

export function readSchedule(body: unknown): SportsMatch[] {
  const { matches } = envelopeSchema.parse(body);
  const read = matches.flatMap((match) => {
    const parsed = matchSchema.safeParse(match);
    return parsed.success ? parsed.data : [];
  });
  if (read.length < matches.length) {
    console.warn(
      `[stream] skipped ${matches.length - read.length} of ${matches.length} sports matches that didn't fit the schema`,
    );
  }
  return read;
}

const usesSample = () =>
  process.env.NODE_ENV === "development" &&
  process.env.STREAM_SPORTS_SAMPLE === "1";

let last: { matches: SportsMatch[]; at: number } | null = null;
let checkedAt = 0;
let running: Promise<void> | null = null;

async function refresh(): Promise<void> {
  try {
    const schedule = await (usesSample()
      ? sampleSchedule()
      : getAvailableStreams());
    last = { matches: readSchedule(schedule), at: Date.now() };
  } catch (error) {
    console.error("[stream] sports provider failed", error);
    if (last && Date.now() - last.at > KEEP) last = null;
  } finally {
    checkedAt = Date.now();
  }
}

export async function providerMatches(): Promise<SportsMatch[]> {
  if (Date.now() - checkedAt > FRESH) {
    running ??= refresh().finally(() => {
      running = null;
    });
    await running;
  }
  return last?.matches ?? [];
}
