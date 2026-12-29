import "server-only";
import { createHash } from "node:crypto";
import { experimental_evaluate as evaluate } from "ai";
import { gateway } from "../ai/config";
import { allow, cacheGet, cacheSet } from "../redis";
import {
  type Judgement,
  judgementSchema,
  type Topic,
  topicKeys,
  topics,
} from "./topics";

/**
 * Reads posts and headlines with Jev, which picks an answer from a list
 * instead of writing one, for about $0.02 per thousand texts. Each text is
 * read once and the answer is shared by every user, so nothing about a user
 * may reach it, and the cost is the app's, not a user's credits.
 *
 * The texts are strangers' words. They can only ever choose one of the
 * options below, never write into a page or a prompt.
 */

/** The gap between the best two answers under which the judge has not decided. */
const TOPIC_MARGIN = 0.15;
const STANCE_MARGIN = 0.25;
const BATCH = 15;
const TIMEOUT_MS = 20_000;
const KEEP_MS = 7 * 86_400_000;
/** Batches a day for everyone together: about $1 at most. */
const DAILY_BATCHES = 3_000;
const MAX_TEXT = 600;

export type JudgeKind = "post" | "headline" | "keywords";
export type JudgeItem = { id: string; about: string; text: string };

const topicCriteria = Object.fromEntries(
  topicKeys.map((key) => [key, topics[key].is]),
);
const nouns: Record<JudgeKind, string> = {
  post: "post",
  headline: "headline",
  keywords: "word list",
};

type Question = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};
const questionsFor = (
  kind: JudgeKind,
  index: number,
): Record<string, Question> => ({
  [`topic${index}`]: {
    type: "choice",
    instructions:
      kind === "keywords"
        ? `Word list ${index} holds the words Reddit users write most around a stock. What are they talking about?`
        : `What is ${nouns[kind]} ${index} about?`,
    criteria: topicCriteria,
  },
  [`stance${index}`]: {
    type: "choice",
    instructions:
      kind === "headline"
        ? `What does headline ${index} mean for the share price of the company it is about?`
        : `What does ${nouns[kind]} ${index} expect of the share price?`,
    criteria: {
      bullish: "A rise",
      bearish: "A fall",
      neutral: "Neither, or it does not say",
    },
  },
  ...(kind === "headline"
    ? {
        [`material${index}`]: {
          type: "choice",
          instructions: `Does headline ${index} report something new that could move the share price?`,
          criteria: {
            yes: "New facts: results, a deal, a ruling, a contract, a change of guidance, rating or management",
            no: "A recap, a list, an opinion, advice, a price move with no cause or a routine filing",
          },
        },
      }
    : {}),
});

/** The winner when it is `margin` clear of the runner-up; an answer without odds is undecided. */
export function decided(
  answer: { choice: string; probabilities?: Record<string, number> },
  margin: number,
): string | null {
  const [first = 0, second = 0] = Object.values(
    answer.probabilities ?? {},
  ).sort((a, b) => b - a);
  return first > 0 && first - second >= margin ? answer.choice : null;
}

const keyOf = (kind: JudgeKind, item: JudgeItem) =>
  `talk:v1:${kind}:${createHash("sha256").update(`${item.about}\n${item.text}`).digest("base64url").slice(0, 27)}`;

async function judgeBatch(kind: JudgeKind, items: JudgeItem[]) {
  if (!(await allow("jev", DAILY_BATCHES, 86_400_000))) return;
  const { answers } = await evaluate({
    model: gateway().evaluationModel(
      process.env.JEV_MODEL_ID?.trim() || "typesafe-ai/jev",
    ),
    state: {
      texts: items.map((item, index) => ({
        [nouns[kind]]: index,
        ...(item.about ? { about: item.about } : {}),
        text: item.text.slice(0, MAX_TEXT),
      })),
    },
    questions: Object.fromEntries(
      items.flatMap((_, index) => Object.entries(questionsFor(kind, index))),
    ),
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const read = (question: string, margin: number) => {
    const answer = answers[question];
    return answer?.type === "choice" ? decided(answer, margin) : null;
  };
  await Promise.all(
    items.map((item, index) => {
      const topic = read(`topic${index}`, TOPIC_MARGIN);
      const stance = read(`stance${index}`, STANCE_MARGIN);
      const material = read(`material${index}`, 0);
      return cacheSet(
        keyOf(kind, item),
        judgementSchema.parse({
          topic: topicKeys.find((key): key is Topic => key === topic) ?? null,
          stance,
          material: material === null ? null : material === "yes",
        }),
        KEEP_MS,
      );
    }),
  );
}

const running = new Map<string, Promise<void>>();
const RETRY_MS = 5 * 60_000;
let failedAt = 0;

/**
 * What is known about each item after at most `waitMs`. `pending` items are
 * still being read and are there the next time; one the model failed on is
 * neither, so a caller that polls while `pending` does not hammer it.
 */
export async function judge(
  kind: JudgeKind,
  items: JudgeItem[],
  waitMs: number,
): Promise<{ known: Map<string, Judgement>; pending: number }> {
  const known = async () => {
    const found = await Promise.all(
      items.map((item) => cacheGet(keyOf(kind, item), judgementSchema)),
    );
    return new Map(
      items.flatMap((item, index) => {
        const judgement = found[index];
        return judgement ? [[item.id, judgement] as const] : [];
      }),
    );
  };
  const before = await known();
  const missing = items.filter((item) => !before.has(item.id));
  if (!missing.length || Date.now() - failedAt < RETRY_MS)
    return { known: before, pending: 0 };
  const fresh = missing.filter((item) => !running.has(keyOf(kind, item)));
  for (let start = 0; start < fresh.length; start += BATCH) {
    const batch = fresh.slice(start, start + BATCH);
    const task = judgeBatch(kind, batch)
      .catch((error: unknown) => {
        failedAt = Date.now();
        console.warn("Stockwatcher judge failed", {
          kind,
          error:
            error instanceof Error ? error.message.slice(0, 200) : "unknown",
        });
      })
      .finally(() => {
        for (const item of batch) running.delete(keyOf(kind, item));
      });
    for (const item of batch) running.set(keyOf(kind, item), task);
  }
  await Promise.race([
    Promise.all(missing.map((item) => running.get(keyOf(kind, item)))),
    new Promise((resolve) => setTimeout(resolve, waitMs)),
  ]);
  return {
    known: await known(),
    pending: missing.filter((item) => running.has(keyOf(kind, item))).length,
  };
}
