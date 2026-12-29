import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  VIVADO_DEFAULT_TIMEOUT_MINUTES,
  type VivadoJob,
  vivadoDesignSchema,
  vivadoFlowSchema,
  vivadoGitSchema,
  vivadoJobIdSchema,
  vivadoJobStatusSchema,
  vivadoMessageCountsSchema,
  vivadoMetricsSchema,
  vivadoStageSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { isMissing, writeAtomic } from "./files";

/**
 * `state.json`. The first seven fields are the ones `vivado-forge` writes for
 * a folder sent from the Mac and reads back for `--status` and `--list`, in
 * Unix seconds; the rest default for its jobs.
 */
export const jobRecordSchema = z.object({
  id: vivadoJobIdSchema,
  argv: z.array(z.string()),
  status: vivadoJobStatusSchema,
  created: z.number(),
  started: z.number().optional(),
  finished: z.number().optional(),
  code: z.number().int().nullish(),
  error: z.string().optional(),

  tool: z.enum(["vivado", "bash"]).default("vivado"),
  /** Directory inside the project the tool starts in. */
  cwd: z.string().default(""),
  project: z.string().nullable().default(null),
  flow: vivadoFlowSchema.default("script"),
  label: z.string().nullable().default(null),
  origin: z.enum(["dashboard", "shell", "cli"]).default("cli"),
  command: z.string().nullable().default(null),
  design: vivadoDesignSchema.nullable().default(null),
  git: vivadoGitSchema.nullable().default(null),
  /** Queue key, lowest first. Null orders by creation. */
  order: z.number().nullable().default(null),
  timeoutMinutes: z
    .number()
    .int()
    .positive()
    .default(VIVADO_DEFAULT_TIMEOUT_MINUTES),
  stages: z.array(vivadoStageSchema).default([]),
  messages: vivadoMessageCountsSchema.default({
    error: 0,
    critical: 0,
    warning: 0,
    info: 0,
  }),
  metrics: vivadoMetricsSchema.nullable().default(null),
  retryOf: vivadoJobIdSchema.nullable().default(null),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;

const iso = (seconds: number) => new Date(seconds * 1_000).toISOString();

export function queueKey(record: JobRecord): number {
  return record.order ?? record.created;
}

/** The Mac command's own flags say nothing about the design. */
function commandOf(record: JobRecord): string {
  if (record.command) return record.command;
  const source = record.argv.indexOf("-source");
  return source >= 0
    ? record.argv.slice(source + 1).join(" ")
    : record.argv.join(" ");
}

export class JobStore {
  private readonly records = new Map<string, JobRecord>();
  /** Writes to one job happen in order. */
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    readonly root: string,
    private readonly log: (message: string, error: unknown) => void,
  ) {}

  directory(id: string): string {
    return join(this.root, vivadoJobIdSchema.parse(id));
  }

  /** Submissions cut short. A recent one may still be uploading from the Mac. */
  async removeAbandoned(olderThanMs = 24 * 3_600_000): Promise<void> {
    for (const id of await readdir(this.root)) {
      if (this.records.has(id) || !vivadoJobIdSchema.safeParse(id).success) {
        continue;
      }
      const path = join(this.root, id);
      const found = await stat(path).catch(() => null);
      const finished = existsSync(join(path, "state.json"));
      if (
        found?.isDirectory() &&
        !finished &&
        Date.now() - found.mtimeMs > olderThanMs
      ) {
        await rm(path, { recursive: true, force: true });
      }
    }
  }

  /** Finds jobs `vivado-forge` has written since the last look. */
  async refresh(): Promise<void> {
    const entries = await readdir(this.root).catch((error: unknown) => {
      if (isMissing(error)) return [];
      throw error;
    });
    const present = new Set(entries);
    for (const id of this.records.keys()) {
      if (!present.has(id)) this.records.delete(id);
    }
    for (const id of entries) {
      if (this.records.has(id) || !vivadoJobIdSchema.safeParse(id).success) {
        continue;
      }
      try {
        const text = await readFile(join(this.root, id, "state.json"), "utf8");
        this.records.set(id, jobRecordSchema.parse(JSON.parse(text)));
      } catch (error) {
        // Still being written, or not a job at all.
        if (!isMissing(error)) this.log(`unreadable job ${id}`, error);
      }
    }
  }

  get(id: string): JobRecord | null {
    return this.records.get(id) ?? null;
  }

  /** Newest first. */
  list(): JobRecord[] {
    return [...this.records.values()].sort(
      (left, right) =>
        right.created - left.created || right.id.localeCompare(left.id),
    );
  }

  /** Next first. */
  queued(): JobRecord[] {
    return [...this.records.values()]
      .filter((record) => record.status === "queued")
      .sort(
        (left, right) =>
          queueKey(left) - queueKey(right) || left.created - right.created,
      );
  }

  running(): JobRecord | null {
    for (const record of this.records.values()) {
      if (record.status === "running") return record;
    }
    return null;
  }

  async create(record: JobRecord): Promise<JobRecord> {
    await mkdir(this.directory(record.id), { recursive: true, mode: 0o700 });
    this.records.set(record.id, record);
    await this.persist(record.id);
    return record;
  }

  async update(id: string, patch: Partial<JobRecord>): Promise<JobRecord> {
    const current = this.records.get(id);
    if (!current) throw new Error(`No job ${id}`);
    const next = { ...current, ...patch };
    this.records.set(id, next);
    await this.persist(id);
    return next;
  }

  async remove(id: string): Promise<void> {
    this.records.delete(id);
    await this.writes.get(id);
    await rm(this.directory(id), { recursive: true, force: true });
  }

  cancelRequested(id: string): boolean {
    return existsSync(join(this.directory(id), "cancel"));
  }

  private persist(id: string): Promise<void> {
    const write = (this.writes.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const record = this.records.get(id);
        if (!record) return;
        await writeAtomic(
          join(this.directory(id), "state.json"),
          JSON.stringify(record),
        );
      });
    this.writes.set(id, write);
    return write.finally(() => {
      if (this.writes.get(id) === write) this.writes.delete(id);
    });
  }

  view(record: JobRecord): VivadoJob {
    const position =
      record.status === "queued"
        ? this.queued().findIndex((queued) => queued.id === record.id) + 1
        : 0;
    return {
      id: record.id,
      projectId: record.project,
      flow: record.flow,
      label: record.label,
      origin: record.origin,
      command: commandOf(record),
      design: record.design,
      git: record.git,
      status: record.status,
      position: position > 0 ? position : null,
      createdAt: iso(record.created),
      startedAt: record.started ? iso(record.started) : null,
      finishedAt: record.finished ? iso(record.finished) : null,
      timeoutMinutes: record.timeoutMinutes,
      exitCode: record.code ?? null,
      error: record.error ?? null,
      stages: record.stages,
      messages: record.messages,
      metrics: record.metrics,
      retryOf: record.retryOf,
    };
  }
}
