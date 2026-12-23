import "server-only";
import type { ChatMessage, ModelParams } from "@repo/llm-core/contract";
import { asc, count, desc, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { cache } from "react";
import {
  db,
  epochMs,
  evalRuns,
  prompts,
  promptVersions,
  rows,
  traces,
} from "./db";
import type { RunStatus } from "./labels";

export interface PromptRow {
  id: string;
  name: string;
  description: string;
  latestVersion: number;
  productionVersion: number | null;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export const loadPrompts = cache(async (): Promise<PromptRow[]> => {
  await connection();
  return db()
    .select({
      id: prompts.id,
      name: prompts.name,
      description: prompts.description,
      latestVersion: prompts.latestVersion,
      productionVersion: prompts.productionVersion,
      archivedAt: sql<number | null>`${epochMs(prompts.archivedAt)}`,
      createdAt: epochMs(prompts.createdAt),
      updatedAt: epochMs(prompts.updatedAt),
    })
    .from(prompts)
    .orderBy(asc(prompts.name));
});

export async function loadPrompt(id: string): Promise<PromptRow | null> {
  return (await loadPrompts()).find((prompt) => prompt.id === id) ?? null;
}

export interface PromptVersion {
  promptId: string;
  version: number;
  messages: ChatMessage[];
  params: ModelParams;
  modelId: string | null;
  note: string;
  at: number;
}

const VERSION_COLUMNS = {
  promptId: promptVersions.promptId,
  version: promptVersions.version,
  messages: promptVersions.messages,
  params: promptVersions.params,
  modelId: promptVersions.modelId,
  note: promptVersions.note,
  at: epochMs(promptVersions.createdAt),
};

export async function loadVersions(id: string): Promise<PromptVersion[]> {
  return db()
    .select(VERSION_COLUMNS)
    .from(promptVersions)
    .where(eq(promptVersions.promptId, id))
    .orderBy(desc(promptVersions.version))
    .limit(200);
}

/** Every version of every live prompt: the playground and a new run choose from it. */
export async function loadPromptLibrary(): Promise<
  (PromptRow & { versions: PromptVersion[] })[]
> {
  const [found, versions] = await Promise.all([
    loadPrompts(),
    db()
      .select(VERSION_COLUMNS)
      .from(promptVersions)
      .orderBy(desc(promptVersions.version))
      .limit(1000),
  ]);
  return found
    .filter((prompt) => prompt.archivedAt === null)
    .map((prompt) => ({
      ...prompt,
      versions: versions.filter((version) => version.promptId === prompt.id),
    }));
}

export type PromptUse = {
  promptId: string;
  version: number | null;
  requests: number;
  errors: number;
  durationP50: number | null;
  output: number;
  cost: number;
  score: number | null;
  last: number;
};

/** Thirty days of traffic per version. */
export function loadPromptUse(promptId?: string): Promise<PromptUse[]> {
  const only = promptId ? sql`and ${traces.promptId} = ${promptId}` : sql``;
  return rows<PromptUse>(sql`
    select ${traces.promptId}::text as "promptId", ${traces.promptVersion} as "version",
      count(*)::float8 as "requests",
      count(*) filter (where ${traces.status} = 'error')::float8 as "errors",
      percentile_cont(0.5) within group (order by ${traces.durationMs}) as "durationP50",
      coalesce(sum(${traces.completionTokens}), 0)::float8 as "output",
      coalesce(sum(${traces.cost}), 0)::float8 as "cost",
      avg((select avg(s.value) from scores s where s.trace_id = ${traces.id}))::float8 as "score",
      (extract(epoch from max(${traces.startedAt})) * 1000)::float8 as "last"
    from ${traces} where ${traces.promptId} is not null and ${traces.source} <> 'eval'
      and ${traces.startedAt} > now() - interval '30 days' ${only}
    group by 1, 2 order by 1, 2 desc`);
}

/** The evals made with a prompt, by how they stand. */
export async function loadPromptRuns(
  promptId: string,
): Promise<{ status: RunStatus; n: number }[]> {
  return db()
    .select({ status: evalRuns.status, n: count() })
    .from(evalRuns)
    .where(eq(evalRuns.promptId, promptId))
    .groupBy(evalRuns.status);
}
