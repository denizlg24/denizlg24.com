import "server-only";
import type { ModelInput } from "@repo/llm-core/contract";
import { asc, desc, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import { db, epochMs, modelRevisions, models, rows, traces } from "./db";

export type ModelRow = ModelInput & {
  revision: number;
  createdAt: number;
  updatedAt: number;
};

export function modelConfig(row: typeof models.$inferSelect): ModelInput {
  return {
    id: row.id,
    description: row.description,
    aliases: row.aliases,
    enabled: row.enabled,
    upstreamUrl: row.upstreamUrl,
    upstreamModel: row.upstreamModel,
    upstreamKeyEnv: row.upstreamKeyEnv,
    contextWindow: row.contextWindow,
    maxOutputTokens: row.maxOutputTokens,
    concurrency: row.concurrency,
    maxQueue: row.maxQueue,
    queueTimeoutMs: row.queueTimeoutMs,
    inputPrice: row.inputPrice,
    cachedInputPrice: row.cachedInputPrice,
    outputPrice: row.outputPrice,
    defaultParams: row.defaultParams,
  };
}

export const loadModels = cache(async (): Promise<ModelRow[]> => {
  await connection();
  const found = await db().select().from(models).orderBy(asc(models.id));
  return found.map((row) => ({
    ...modelConfig(row),
    revision: row.revision,
    createdAt: row.createdAt.getTime(),
    updatedAt: row.updatedAt.getTime(),
  }));
});

export async function loadModel(id: string): Promise<ModelRow | null> {
  return (await loadModels()).find((model) => model.id === id) ?? null;
}

export type ModelActivity = {
  modelId: string;
  requests: number;
  errors: number;
  ttftP50: number | null;
  tokensPerSecond: number | null;
  last: number | null;
};

export async function loadModelActivity(): Promise<Map<string, ModelActivity>> {
  const found = await rows<ModelActivity>(sql`
    select ${traces.modelId} as "modelId", count(*)::float8 as "requests",
      count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
      percentile_cont(0.5) within group (order by ${traces.ttftMs}) as "ttftP50",
      (sum(${traces.completionTokens})::float8 / nullif(sum(${traces.predictedMs}), 0) * 1000)::float8 as "tokensPerSecond",
      (extract(epoch from max(${traces.startedAt})) * 1000)::float8 as "last"
    from ${traces} where ${traces.startedAt} > now() - interval '24 hours' group by 1`);
  return new Map(found.map((row) => [row.modelId, row]));
}

export interface Revision {
  revision: number;
  config: ModelInput;
  note: string;
  actor: string;
  at: number;
}

export async function loadRevisions(modelId: string): Promise<Revision[]> {
  return db()
    .select({
      revision: modelRevisions.revision,
      config: modelRevisions.config,
      note: modelRevisions.note,
      actor: modelRevisions.actor,
      at: epochMs(modelRevisions.createdAt),
    })
    .from(modelRevisions)
    .where(eq(modelRevisions.modelId, modelId))
    .orderBy(desc(modelRevisions.revision))
    .limit(200);
}
