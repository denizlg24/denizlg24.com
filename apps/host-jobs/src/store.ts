import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  type HostJob,
  hostJobIdSchema,
  hostJobProgressRuleSchema,
  hostJobProgressSchema,
  hostJobStatusSchema,
  hostJobUsageSchema,
  hostWorkspaceIdSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import { isMissing, writeAtomic } from "./files";

export const jobRecordSchema = z.object({
  id: hostJobIdSchema,
  workspaceId: hostWorkspaceIdSchema,
  command: z.string(),
  label: z.string().nullable(),
  status: hostJobStatusSchema,
  /** Lowest first. */
  order: z.number(),
  cpus: z.number(),
  memoryGb: z.number(),
  weight: z.number(),
  timeoutMinutes: z.number(),
  interactive: z.boolean(),
  resume: z.boolean(),
  attempts: z.number(),
  /** The boot it was last started in. */
  bootId: z.string().nullable(),
  paused: z.boolean(),
  /** Someone asked for it, so its end by a signal is not an interruption. */
  cancelRequested: z.boolean(),
  /** Fills its workspace, which nothing else may use meanwhile. */
  clone: z.boolean(),
  progressRule: hostJobProgressRuleSchema.nullable(),
  progress: hostJobProgressSchema.nullable(),
  usage: hostJobUsageSchema.nullable(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  error: z.string().nullable(),
  retryOf: hostJobIdSchema.nullable(),
});
export type JobRecord = z.infer<typeof jobRecordSchema>;

export class JobStore {
  private readonly records = new Map<string, JobRecord>();
  /** Writes to one job happen in order. */
  private readonly writes = new Map<string, Promise<void>>();

  constructor(
    readonly root: string,
    private readonly log: (message: string, error: unknown) => void,
  ) {}

  directory(id: string): string {
    return join(this.root, hostJobIdSchema.parse(id));
  }

  async load(): Promise<void> {
    for (const id of await readdir(this.root)) {
      if (!hostJobIdSchema.safeParse(id).success) continue;
      try {
        const text = await readFile(join(this.root, id, "state.json"), "utf8");
        this.records.set(id, jobRecordSchema.parse(JSON.parse(text)));
      } catch (error) {
        if (!isMissing(error)) {
          this.log(`unreadable job ${id}`, error);
          continue;
        }
        // Cut short while it was created, or the remains of a deleted one.
        await rm(join(this.root, id), { recursive: true, force: true }).catch(
          (cause: unknown) => this.log(`leftover job ${id}`, cause),
        );
      }
    }
  }

  get(id: string): JobRecord | null {
    return this.records.get(id) ?? null;
  }

  /** Running, then queued in order, then the rest with the newest first. */
  list(): JobRecord[] {
    const rank = (record: JobRecord) =>
      record.status === "running" ? 0 : record.status === "queued" ? 1 : 2;
    return [...this.records.values()].sort(
      (left, right) =>
        rank(left) - rank(right) ||
        (left.status === "queued"
          ? left.order - right.order
          : (right.finishedAt ?? right.startedAt ?? "").localeCompare(
              left.finishedAt ?? left.startedAt ?? "",
            )) ||
        right.createdAt.localeCompare(left.createdAt),
    );
  }

  queued(): JobRecord[] {
    return this.list().filter((record) => record.status === "queued");
  }

  running(): JobRecord[] {
    return this.list().filter((record) => record.status === "running");
  }

  async create(record: JobRecord): Promise<JobRecord> {
    await mkdir(this.directory(record.id), { mode: 0o750 });
    this.records.set(record.id, record);
    await this.persist(record.id);
    return record;
  }

  /** In memory only: readings that change every second. */
  note(
    id: string,
    patch: Pick<Partial<JobRecord>, "progress" | "usage">,
  ): void {
    const current = this.records.get(id);
    if (current) this.records.set(id, { ...current, ...patch });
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

  view(record: JobRecord, waitingFor: HostJob["waitingFor"] = null): HostJob {
    const { order, cancelRequested, bootId, clone, ...job } = record;
    const position =
      record.status === "queued"
        ? this.queued().findIndex(({ id }) => id === record.id) + 1
        : 0;
    return {
      ...job,
      position: position || null,
      waitingFor: position === 1 ? waitingFor : null,
    };
  }
}
