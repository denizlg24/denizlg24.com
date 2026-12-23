import "server-only";
import type { JsonValue } from "@repo/llm-core/schema";
import { and, eq, inArray, sql } from "drizzle-orm";
import { withPrompt } from "./conversation";
import {
  type Db,
  datasetItems,
  db,
  evalResults,
  promptVersions,
  type Tx,
  tracePayloads,
  traces,
} from "./db";

export interface StoredRequest {
  traceId: string;
  request: JsonValue;
  outputText: string;
}

/**
 * The stored requests of some traces as the model got them. A saved prompt is
 * stored by reference, and an eval's variables only in the dataset item.
 */
export async function loadRequests(
  ids: readonly string[],
  from: Db | Tx = db(),
): Promise<StoredRequest[]> {
  if (ids.length === 0) return [];
  const found = await from
    .select({
      traceId: tracePayloads.traceId,
      request: tracePayloads.request,
      outputText: tracePayloads.outputText,
      messages: promptVersions.messages,
      variables: datasetItems.variables,
    })
    .from(tracePayloads)
    .innerJoin(traces, eq(traces.id, tracePayloads.traceId))
    .leftJoin(
      promptVersions,
      and(
        eq(promptVersions.promptId, traces.promptId),
        eq(promptVersions.version, traces.promptVersion),
      ),
    )
    .leftJoin(
      evalResults,
      and(
        eq(evalResults.runId, traces.evalRunId),
        eq(evalResults.traceId, traces.id),
      ),
    )
    .leftJoin(datasetItems, eq(datasetItems.id, evalResults.itemId))
    .where(inArray(tracePayloads.traceId, [...ids]));
  return found.map(({ traceId, request, outputText, messages, variables }) => ({
    traceId,
    outputText,
    request: withPrompt(request, messages && { messages, variables }),
  }));
}

export async function loadRequest(id: string): Promise<StoredRequest | null> {
  return (await loadRequests([id]))[0] ?? null;
}

/** What the model said beside its text, and whether the raw answer was kept. */
export async function loadAnswer(id: string) {
  const [row] = await db()
    .select({
      reasoningText: tracePayloads.reasoningText,
      toolCalls: tracePayloads.toolCalls,
      hasResponse: sql<boolean>`${tracePayloads.response} is not null`,
    })
    .from(tracePayloads)
    .where(eq(tracePayloads.traceId, id));
  return row ?? null;
}
