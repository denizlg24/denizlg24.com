import { spans, tracePayloads, traces } from "@repo/llm-core/schema";
import { and, eq } from "drizzle-orm";
import type { Database } from "./db";
import { logError } from "./log";

export type TraceRow = typeof traces.$inferInsert;
export type PayloadRow = typeof tracePayloads.$inferInsert;
export type SpanRow = typeof spans.$inferInsert;

const FOREIGN_KEY_VIOLATION = "23503";

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined;
  const cause = error.cause instanceof Error ? error.cause : error;
  return "code" in cause && typeof cause.code === "string"
    ? cause.code
    : undefined;
}

/** The writes of one trace, in order, none of which can fail the request. */
export class TraceWriter {
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: Database,
    private readonly onFailure: () => void,
    private readonly track: (write: Promise<void>) => void,
  ) {}

  private append(write: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(write).catch((error) => {
      this.onFailure();
      logError("trace write", error);
    });
    this.track(this.chain);
    return this.chain;
  }

  queued(row: TraceRow): void {
    const snapshot = { ...row };
    void this.append(async () => {
      await this.db.insert(traces).values(snapshot).onConflictDoNothing();
    });
  }

  running(id: string, queueMs: number): void {
    void this.append(async () => {
      await this.db
        .update(traces)
        .set({ status: "running", queueMs })
        .where(and(eq(traces.id, id), eq(traces.status, "queued")));
    });
  }

  /**
   * Writes the whole row rather than updating it, so a failed insert at arrival
   * does not lose how the request ended.
   */
  finish(
    row: TraceRow,
    payload: PayloadRow | null,
    spanRows: SpanRow[],
  ): Promise<void> {
    const write = (trace: TraceRow) =>
      this.db.transaction(async (tx) => {
        await tx
          .insert(traces)
          .values(trace)
          .onConflictDoUpdate({ target: traces.id, set: trace });
        if (payload) {
          await tx.insert(tracePayloads).values(payload).onConflictDoUpdate({
            target: tracePayloads.traceId,
            set: payload,
          });
        }
        // A commit that timed out may have landed before the retry.
        await tx.delete(spans).where(eq(spans.traceId, trace.id));
        if (spanRows.length > 0) await tx.insert(spans).values(spanRows);
      });
    return this.append(async () => {
      try {
        await write(row);
      } catch (error) {
        // The key can be deleted while its request runs.
        await write(
          errorCode(error) === FOREIGN_KEY_VIOLATION
            ? { ...row, keyId: null }
            : row,
        );
      }
    });
  }
}
