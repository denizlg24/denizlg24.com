import "server-only";
import { desc } from "drizzle-orm";
import { connection } from "next/server";
import { loadDatasets } from "./datasets";
import { db, evalRuns, traces } from "./db";
import { loadKeys } from "./keys";
import { loadModels } from "./models";
import { loadPrompts } from "./prompts";
import { loadSettings } from "./settings";

export interface ShellRecords {
  paused: boolean;
  keys: { id: string; name: string; prefix: string }[];
  models: { id: string; aliases: string[]; enabled: boolean }[];
  prompts: { id: string; name: string }[];
  datasets: { id: string; name: string; items: number }[];
  runs: { id: string; name: string; modelId: string }[];
  traces: { id: string; keyName: string; preview: string }[];
  activeRuns: number;
}

/** What ⌘K searches, and the counts beside the navigation. */
export async function loadShell(): Promise<ShellRecords> {
  await connection();
  const [settings, keys, models, prompts, datasets, runs, recent] =
    await Promise.all([
      loadSettings(),
      loadKeys(),
      loadModels(),
      loadPrompts(),
      loadDatasets(),
      db()
        .select({
          id: evalRuns.id,
          name: evalRuns.name,
          modelId: evalRuns.modelId,
          status: evalRuns.status,
        })
        .from(evalRuns)
        .orderBy(desc(evalRuns.createdAt))
        .limit(40),
      db()
        .select({
          id: traces.id,
          keyName: traces.keyName,
          preview: traces.inputPreview,
        })
        .from(traces)
        .orderBy(desc(traces.startedAt))
        .limit(25),
    ]);
  return {
    paused: settings.paused,
    keys: keys.map(({ id, name, prefix }) => ({ id, name, prefix })),
    models: models.map(({ id, aliases, enabled }) => ({
      id,
      aliases,
      enabled,
    })),
    prompts: prompts.map(({ id, name }) => ({ id, name })),
    datasets: datasets.map(({ id, name, items }) => ({ id, name, items })),
    runs: runs.map(({ id, name, modelId }) => ({ id, name, modelId })),
    traces: recent.map((trace) => ({
      ...trace,
      preview: trace.preview.slice(0, 80),
    })),
    activeRuns: runs.filter(
      (run) => run.status === "queued" || run.status === "running",
    ).length,
  };
}
