import { randomBytes } from "node:crypto";
import type { Scorer } from "@repo/llm-core/contract";
import {
  datasetItems,
  evalResults,
  evalRuns,
  scores,
} from "@repo/llm-core/schema";
import { and, asc, eq, inArray } from "drizzle-orm";
import { NullChannel } from "../channel";
import type { ConfigCache } from "../config";
import { createDatabase, type Database, LOCKS, type LockSession } from "../db";
import { cleanText, type JsonObject } from "../json";
import { describeError, logError } from "../log";
import type { Outcome, Pipeline } from "../pipeline";
import type { PromptReference } from "../prompts";
import { judgeMessages, parseVerdict, score, scorerLabels } from "./scorers";

type Run = typeof evalRuns.$inferSelect;
type Item = typeof datasetItems.$inferSelect;
type Result = typeof evalResults.$inferInsert;

const POLL_MS = 5000;
const MAX_ATTEMPTS = 3;

/** The request never got its answer for a reason that is not the model's. */
class Interrupted extends Error {}

export class EvalWorker {
  private stopped = false;
  private woken = false;
  private rouse: (() => void) | null = null;
  private done: Promise<void> = Promise.resolve();
  private readonly attempts = new Map<string, number>();

  constructor(
    private readonly services: {
      db: Database;
      config: ConfigCache;
      pipeline: Pipeline;
      lock: LockSession;
    },
  ) {}

  start(): void {
    this.done = this.loop();
  }

  wake(): void {
    this.woken = true;
    this.rouse?.();
  }

  halt(): void {
    this.stopped = true;
    this.wake();
  }

  async stop(): Promise<void> {
    this.halt();
    await this.done;
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      this.woken = false;
      try {
        await this.drain();
      } catch (error) {
        logError("evaluation worker", error);
      }
      if (this.woken || this.stopped) continue;
      let timer: Timer | undefined;
      await new Promise<void>((resolve) => {
        this.rouse = resolve;
        timer = setTimeout(resolve, POLL_MS);
      });
      clearTimeout(timer);
      this.rouse = null;
    }
  }

  private async drain(): Promise<void> {
    const { config, lock, db } = this.services;
    while (!this.stopped && !(await config.settings()).paused) {
      const run = await this.claim();
      if (!run) return;
      try {
        const finished = await this.process(run);
        this.attempts.delete(run.id);
        if (!finished) return;
      } catch (error) {
        const attempts = (this.attempts.get(run.id) ?? 0) + 1;
        this.attempts.set(run.id, attempts);
        if (attempts >= MAX_ATTEMPTS) {
          await db
            .update(evalRuns)
            .set({
              status: "failed",
              error: cleanText(describeError(error)),
              finishedAt: new Date(),
            })
            .where(
              and(eq(evalRuns.id, run.id), eq(evalRuns.status, "running")),
            );
        }
        throw error;
      } finally {
        await lock.unlock(LOCKS.evalRun, run.id);
      }
    }
  }

  /**
   * The oldest run that is waiting, or was running in a process that is gone:
   * a live one still holds the run's advisory lock.
   */
  private async claim(): Promise<Run | null> {
    const { lock } = this.services;
    const session = createDatabase(await lock.connect());
    return session.transaction(async (tx) => {
      const open = await tx
        .select()
        .from(evalRuns)
        .where(inArray(evalRuns.status, ["queued", "running"]))
        .orderBy(asc(evalRuns.createdAt), asc(evalRuns.id))
        .limit(20)
        .for("update", { skipLocked: true });
      for (const run of open) {
        if (!(await lock.tryLock(LOCKS.evalRun, run.id))) continue;
        const [claimed] = await tx
          .update(evalRuns)
          .set({ status: "running", startedAt: run.startedAt ?? new Date() })
          .where(eq(evalRuns.id, run.id))
          .returning();
        return claimed ?? null;
      }
      return null;
    });
  }

  /** False when the run has to wait: stopping, paused, or the lock was lost. */
  private async process(run: Run): Promise<boolean> {
    const { db, config, lock } = this.services;
    const items = await db
      .select()
      .from(datasetItems)
      .where(eq(datasetItems.datasetId, run.datasetId))
      .orderBy(asc(datasetItems.createdAt), asc(datasetItems.id));
    const finished = await db
      .select({ itemId: evalResults.itemId })
      .from(evalResults)
      .where(eq(evalResults.runId, run.id));
    const done = new Set(finished.map((result) => result.itemId));
    const model = await config.findModel(run.modelId);
    await db
      .update(evalRuns)
      .set({ total: items.length, modelRevision: model?.revision ?? null })
      .where(eq(evalRuns.id, run.id));
    const labels = scorerLabels(run.scorers);

    for (const item of items) {
      if (done.has(item.id)) continue;
      if (this.stopped || (await config.settings()).paused) return false;
      if (!(await lock.alive())) return false;
      const [current] = await db
        .select({ status: evalRuns.status })
        .from(evalRuns)
        .where(eq(evalRuns.id, run.id));
      if (current?.status !== "running") return true;
      let result: Result;
      try {
        result = await this.item(run, item, labels);
      } catch (error) {
        if (error instanceof Interrupted) return false;
        throw error;
      }
      await db.insert(evalResults).values(result).onConflictDoNothing();
      await this.progress(run.id);
    }

    await this.progress(run.id);
    await db
      .update(evalRuns)
      .set({ status: "completed", finishedAt: new Date() })
      .where(and(eq(evalRuns.id, run.id), eq(evalRuns.status, "running")));
    return true;
  }

  private async progress(runId: string): Promise<void> {
    const { db } = this.services;
    const results = await db
      .select({ scores: evalResults.scores, error: evalResults.error })
      .from(evalResults)
      .where(eq(evalResults.runId, runId));
    const scored = results.filter((result) => result.error === null);
    const totals = new Map<string, { sum: number; count: number }>();
    for (const result of scored) {
      for (const [label, value] of Object.entries(result.scores)) {
        const total = totals.get(label) ?? { sum: 0, count: 0 };
        totals.set(label, {
          sum: total.sum + value,
          count: total.count + 1,
        });
      }
    }
    await db
      .update(evalRuns)
      .set({
        completed: scored.length,
        failed: results.length - scored.length,
        summary: Object.fromEntries(
          [...totals].map(([label, { sum, count }]) => [label, sum / count]),
        ),
      })
      .where(eq(evalRuns.id, runId));
  }

  private async ask(
    run: Run,
    body: JsonObject,
    prompt?: PromptReference,
  ): Promise<Outcome> {
    if (this.stopped) throw new Interrupted();
    const outcome = await this.services.pipeline.execute({
      endpoint: "chat.completions",
      source: "eval",
      principal: { kind: "internal", name: "eval" },
      body,
      headers: new Headers(),
      ip: null,
      prompt,
      evalRunId: run.id,
      requestId: `req_${randomBytes(12).toString("hex")}`,
      channel: () => new NullChannel(),
    }).outcome;
    if (outcome.abortedBy === "shutdown" || outcome.errorType === "paused") {
      throw new Interrupted();
    }
    return outcome;
  }

  private async item(run: Run, item: Item, labels: string[]): Promise<Result> {
    const base = { runId: run.id, itemId: item.id };
    let answer: Outcome | undefined;
    try {
      answer = await this.ask(
        run,
        {
          model: run.modelId,
          messages: item.messages.map(({ role, content }) => ({
            role,
            content,
          })),
          ...run.params,
        },
        run.promptId
          ? {
              id: run.promptId,
              version: run.promptVersion ?? undefined,
              variables: item.variables,
            }
          : undefined,
      );
      if (answer.status !== "ok") {
        throw new Error(answer.errorMessage ?? answer.status);
      }
      const values: Record<string, number> = {};
      const comments: Record<string, string> = {};
      for (const [index, scorer] of run.scorers.entries()) {
        const label = labels[index] ?? scorer.kind;
        if (scorer.kind === "judge") {
          const verdict = await this.judge(run, item, scorer, answer.output);
          values[label] = verdict.score;
          comments[label] = cleanText(verdict.reason);
        } else {
          values[label] = await score(scorer, {
            output: answer.output,
            expected: item.expected,
            latencyMs: answer.durationMs - answer.queueMs,
          });
        }
      }
      await this.recordScores(answer.traceId, values, comments);
      return {
        ...base,
        traceId: answer.traceId,
        output: cleanText(answer.output),
        scores: values,
        comments,
        durationMs: answer.durationMs,
      };
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      return {
        ...base,
        traceId: answer?.traceId ?? null,
        output: cleanText(answer?.output ?? ""),
        error: cleanText(describeError(error)),
        durationMs: answer?.durationMs ?? null,
      };
    }
  }

  private async judge(
    run: Run,
    item: Item,
    scorer: Extract<Scorer, { kind: "judge" }>,
    output: string,
  ) {
    const outcome = await this.ask(run, {
      model: scorer.modelId,
      messages: judgeMessages({
        criteria: scorer.criteria,
        input: item.messages,
        expected: item.expected,
        output,
      }).map(({ role, content }) => ({ role, content })),
      temperature: 0,
      enable_thinking: false,
      response_format: { type: "json_object" },
    });
    if (outcome.status !== "ok") {
      throw new Error(`Judge: ${outcome.errorMessage ?? outcome.status}`);
    }
    return parseVerdict(outcome.output);
  }

  private async recordScores(
    traceId: string,
    values: Record<string, number>,
    comments: Record<string, string>,
  ): Promise<void> {
    for (const [name, value] of Object.entries(values)) {
      const comment = comments[name] ?? null;
      await this.services.db
        .insert(scores)
        .values({
          traceId,
          name: cleanText(name),
          value,
          comment,
          source: "evaluator",
        })
        .onConflictDoUpdate({
          target: [scores.traceId, scores.name, scores.source],
          set: { value, comment },
        })
        // The trace may have failed to write; the result stands without it.
        .catch((error) => logError("evaluator score", error));
    }
  }
}
