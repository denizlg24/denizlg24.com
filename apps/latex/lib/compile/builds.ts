import "server-only";

import { createHash } from "node:crypto";
import { and, desc, eq, inArray, notInArray } from "drizzle-orm";

import { db } from "@/db";
import { assets, builds, people } from "@/db/schema";
import { listFiles, mainFile } from "@/lib/project/doc";
import { publish } from "@/lib/sync/bus";
import { covers, loadDoc } from "@/lib/sync/log";
import type { Viewer } from "@/lib/viewer";
import { Queue } from "./queue";
import { type BuildInput, build } from "./tectonic";
import type { BuildSummary, CompileEvent } from "./types";

const queue = new Queue(Number(process.env.LATEX_BUILDS_AT_ONCE) || 2);
const KEEP = 3;

class CompileError extends Error {}

/**
 * The project as its log has it, once the log contains everything the asker
 * had typed. Without the wait, a build could quietly miss the last sentence.
 */
async function inputFor(
  projectId: string,
  vector: Uint8Array,
): Promise<{ input: BuildInput; hash: string }> {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const loaded = await loadDoc(projectId);
    if (!loaded) throw new CompileError("This project no longer exists");
    if (!covers(loaded.doc, vector)) {
      await new Promise((done) => setTimeout(done, 250));
      continue;
    }
    const main = mainFile(loaded.doc);
    if (!main) throw new CompileError("There is no .tex file to typeset");
    const files = listFiles(loaded.doc);
    const shas = files.flatMap((file) =>
      file.kind === "asset" ? [file.asset.sha] : [],
    );
    const bodies = new Map(
      shas.length
        ? (
            await db
              .select({ sha: assets.sha, body: assets.body })
              .from(assets)
              .where(
                and(eq(assets.projectId, projectId), inArray(assets.sha, shas)),
              )
          ).map((row) => [row.sha, row.body] as const)
        : [],
    );
    const hash = createHash("sha256").update(main.path);
    const input: BuildInput = { projectId, main: main.path, files: [] };
    for (const file of files) {
      const body =
        file.kind === "text"
          ? file.text.toString()
          : bodies.get(file.asset.sha);
      if (body === undefined) continue;
      input.files.push({ path: file.path, body });
      hash
        .update(`\0${file.path}\0`)
        .update(file.kind === "text" ? file.text.toString() : file.asset.sha);
    }
    loaded.doc.destroy();
    return { input, hash: hash.digest("hex") };
  }
  throw new CompileError("Your last edits are still being saved. Try again.");
}

const summary = {
  id: builds.id,
  ok: builds.ok,
  pages: builds.pages,
  diagnostics: builds.diagnostics,
  log: builds.log,
  by: people.name,
  ms: builds.ms,
  createdAt: builds.createdAt,
};

function present(
  row: Omit<BuildSummary, "at" | "by"> & {
    by: string | null;
    createdAt: Date;
  },
): BuildSummary {
  const { createdAt, by, ...rest } = row;
  return { ...rest, by: by ?? "", at: createdAt.toISOString() };
}

export async function latestBuild(
  projectId: string,
  onlyGood = false,
): Promise<BuildSummary | null> {
  const [row] = await db
    .select(summary)
    .from(builds)
    .leftJoin(people, eq(people.id, builds.personId))
    .where(
      onlyGood
        ? and(eq(builds.projectId, projectId), eq(builds.ok, true))
        : eq(builds.projectId, projectId),
    )
    .orderBy(desc(builds.createdAt))
    .limit(1);
  return row ? present(row) : null;
}

async function reusable(projectId: string, hash: string) {
  const [row] = await db
    .select({ ...summary, inputHash: builds.inputHash })
    .from(builds)
    .leftJoin(people, eq(people.id, builds.personId))
    .where(eq(builds.projectId, projectId))
    .orderBy(desc(builds.createdAt))
    .limit(1);
  if (!row || row.inputHash !== hash || !row.ok) return null;
  const { inputHash: _, ...rest } = row;
  return present(rest);
}

const projectQueues = new Map<string, Queue>();

export async function compile(
  projectId: string,
  viewer: Viewer,
  vector: Uint8Array,
  emit: (event: CompileEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let own = projectQueues.get(projectId);
  if (!own) {
    own = new Queue(1);
    projectQueues.set(projectId, own);
  }
  const queued = (ahead: number) => emit({ type: "queued", ahead });
  const leaveProject = await own.enter(queued, signal);
  try {
    const { input, hash } = await inputFor(projectId, vector);
    const known = await reusable(projectId, hash);
    if (known) {
      emit({ type: "done", build: known, reused: true });
      return;
    }
    const leave = await queue.enter(queued, signal);
    try {
      emit({ type: "running" });
      void publish({
        kind: "notice",
        project: projectId,
        notice: { type: "building", by: viewer.name },
      });
      const started = Date.now();
      const result = await build(
        input,
        (text) => emit({ type: "log", text }),
        signal,
      );
      const [row] = await db
        .insert(builds)
        .values({
          projectId,
          inputHash: hash,
          ok: result.ok,
          pages: result.pages,
          pdf: result.pdf,
          synctex: result.synctex,
          log: result.log,
          diagnostics: result.diagnostics.length
            ? result.diagnostics
            : result.ok
              ? []
              : [
                  {
                    file: null,
                    line: null,
                    message: result.message,
                    context: "",
                  },
                ],
          personId: viewer.id,
          ms: Date.now() - started,
        })
        .returning({
          id: builds.id,
          ok: builds.ok,
          pages: builds.pages,
          diagnostics: builds.diagnostics,
          log: builds.log,
          ms: builds.ms,
          createdAt: builds.createdAt,
        });
      if (!row) throw new CompileError("The build could not be saved");
      emit({
        type: "done",
        build: present({ ...row, by: viewer.name }),
        reused: false,
      });
      await publish({
        kind: "notice",
        project: projectId,
        notice: { type: "build", build: row.id, ok: row.ok, by: viewer.name },
      });
      await prune(projectId);
    } finally {
      leave();
    }
  } catch (error) {
    if (signal.aborted) return;
    if (!(error instanceof CompileError)) console.error("compile", error);
    emit({
      type: "failed",
      message:
        error instanceof CompileError
          ? error.message
          : "Typesetting failed on our side. Try again.",
    });
  } finally {
    leaveProject();
  }
}

/** The newest few, and always the newest one that worked. */
async function prune(projectId: string): Promise<void> {
  const recent = await db
    .select({ id: builds.id })
    .from(builds)
    .where(eq(builds.projectId, projectId))
    .orderBy(desc(builds.createdAt))
    .limit(KEEP);
  const good = await latestBuild(projectId, true);
  const keep = [...recent.map((row) => row.id), ...(good ? [good.id] : [])];
  await db
    .delete(builds)
    .where(and(eq(builds.projectId, projectId), notInArray(builds.id, keep)));
}
