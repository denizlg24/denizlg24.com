import "server-only";
import { experimental_evaluate as evaluate } from "ai";
import { z } from "zod";
import { gateway } from "../ai/config";
import type { FundRow } from "../funds";
import { allow, cacheGet, cacheSet } from "../redis";
import { decided } from "../talk/judge";
import { categoryNames, fundCategories, plainCategory } from "./categories";

/**
 * Files the funds nobody publishes a category for, from their names: all the
 * European ones and a few in the US. Jev picks from Morningstar's own list;
 * on 240 US funds whose category is known it gave the same one 79% of the
 * time, so the app shows these as estimates. A name is read once, for
 * everybody, on the app's account.
 */
const KEY = "fund-class:v1";
const KEEP_MS = 180 * 86_400_000;
const BATCH = 8;
const CONCURRENCY = 4;
/** Batches a day, twice what reading every fund afresh takes. */
const DAILY_BATCHES = 1_000;
const TIMEOUT_MS = 30_000;
const SAVE_EVERY = 40;
const RETRY_MS = 10 * 60_000;
/** The lead the best answer needs over the next. */
const MARGIN = 0.1;

/** Null for a name the model could not place. */
const answersSchema = z.record(z.string(), z.string().nullable());
type Answers = z.infer<typeof answersSchema>;

async function read(names: string[]): Promise<Answers> {
  const { answers } = await evaluate({
    model: gateway().evaluationModel(
      process.env.JEV_MODEL_ID?.trim() || "typesafe-ai/jev",
    ),
    state: { funds: names.map((name, fund) => ({ fund, name })) },
    questions: Object.fromEntries(
      names.map((_, fund) => [
        `fund${fund}`,
        {
          type: "choice" as const,
          instructions: `Which category does fund ${fund} belong to?`,
          criteria: fundCategories,
        },
      ]),
    ),
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return Object.fromEntries(
    names.map((name, fund) => {
      const answer = answers[`fund${fund}`];
      const choice = answer?.type === "choice" ? decided(answer, MARGIN) : null;
      return [name, choice && categoryNames.includes(choice) ? choice : null];
    }),
  );
}

/** Names waiting to be read. Both regions add to it, and one run empties it. */
const queue = new Set<string>();
let running: Promise<void> | null = null;
let failedAt = 0;

const failed = (error: unknown) => {
  failedAt = Date.now();
  console.warn("Stockwatcher fund categories failed", {
    error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
  });
};

/** Another container may have added to it since. */
const save = async (known: Answers) =>
  cacheSet(KEY, { ...(await cacheGet(KEY, answersSchema)), ...known }, KEEP_MS);

async function classify() {
  const known = { ...(await cacheGet(KEY, answersSchema)) };
  let failures = 0;
  let done = 0;
  const worker = async () => {
    while (queue.size && failures < CONCURRENCY) {
      const batch = [...queue].slice(0, BATCH);
      for (const name of batch) queue.delete(name);
      if (!(await allow("fund-class", DAILY_BATCHES, 86_400_000))) return;
      try {
        Object.assign(known, await read(batch));
        if (++done % SAVE_EVERY === 0) await save(known);
      } catch (error) {
        failures++;
        failed(error);
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  queue.clear();
  await save(known);
}

/** The rows with a category filled in where one is known. `pending` more are being read. */
export async function withCategories(
  rows: FundRow[],
): Promise<{ rows: FundRow[]; pending: number }> {
  const known = (await cacheGet(KEY, answersSchema)) ?? {};
  const missing = [
    ...new Set(
      rows
        .filter((row) => !row.category && known[row.name] === undefined)
        .map((row) => row.name),
    ),
  ];
  const able =
    Boolean(process.env.AI_GATEWAY_API_KEY?.trim()) &&
    Date.now() - failedAt > RETRY_MS;
  if (missing.length && able) {
    for (const name of missing) queue.add(name);
    running ??= classify()
      .catch(failed)
      .finally(() => {
        running = null;
      });
  }
  return {
    rows: rows.map((row) => {
      if (row.category)
        return { ...row, category: plainCategory(row.category) };
      const category = known[row.name];
      return category ? { ...row, category, categoryEstimated: true } : row;
    }),
    pending: able ? missing.length : 0,
  };
}
