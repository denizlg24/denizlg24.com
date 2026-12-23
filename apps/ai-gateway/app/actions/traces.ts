"use server";
import { scoreInputSchema } from "@repo/llm-core/contract";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { ActionResult } from "@/lib/action-result";
import { scores, traces } from "@/lib/db";
import { gatewayFetch } from "@/lib/gateway";
import { RefusedError, write } from "@/lib/write";

const traceId = z.string().regex(/^[\w-]{1,80}$/);

/** The same name again replaces the owner's earlier score. */
export async function scoreTrace(
  trace: string,
  input: z.input<typeof scoreInputSchema>,
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const id = traceId.parse(trace);
    const values = scoreInputSchema.parse(input);
    const [row] = await tx
      .select({ id: traces.id })
      .from(traces)
      .where(eq(traces.id, id));
    if (!row) throw new RefusedError("The trace is gone");
    await tx
      .insert(scores)
      .values({ traceId: id, ...values, source: "human" })
      .onConflictDoUpdate({
        target: [scores.traceId, scores.name, scores.source],
        set: {
          value: values.value,
          comment: values.comment,
          createdAt: sql`now()`,
        },
      });
    await audit("trace.score", "trace", id, {
      name: values.name,
      value: values.value,
    });
    return null;
  });
}

export async function deleteScore(
  trace: string,
  scoreId: string,
): Promise<ActionResult> {
  return write(async ({ tx, audit }) => {
    const id = traceId.parse(trace);
    const [row] = await tx
      .delete(scores)
      .where(
        and(eq(scores.id, z.uuid().parse(scoreId)), eq(scores.traceId, id)),
      )
      .returning({ name: scores.name });
    if (!row) throw new RefusedError("The score is gone");
    await audit("trace.unscore", "trace", id, { name: row.name });
    return null;
  });
}

/** The gateway owns a live request, so it is asked first and then audited. */
export async function cancelRequest(trace: string): Promise<ActionResult> {
  return write(async ({ audit }) => {
    const id = traceId.parse(trace);
    let response: Response | null;
    try {
      response = await gatewayFetch(`/internal/requests/${id}/cancel`, {
        method: "POST",
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      response = null;
    }
    if (!response) throw new RefusedError("The gateway did not answer");
    if (response.status === 404)
      throw new RefusedError("The request has already ended");
    if (!response.ok)
      throw new RefusedError(`The gateway answered ${response.status}`);
    await audit("trace.cancel", "trace", id);
    return null;
  });
}
