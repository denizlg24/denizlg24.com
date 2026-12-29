import { randomBytes } from "node:crypto";
import { mkdir, rm, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type createVivadoJobInputSchema,
  isVivadoJobActive,
  type VivadoDesign,
  type VivadoJob,
  type VivadoJobList,
  type vivadoJobListQuerySchema,
} from "@repo/schemas/cloud";
import type { z } from "zod";
import { AgentError } from "./errors";
import { walk } from "./files";
import { type FlowPlan, planFlow } from "./flow";
import { matchDesign, type Projects } from "./projects";
import type { Queue } from "./queue";
import { findTops } from "./scan";
import { type JobRecord, type JobStore, jobRecordSchema } from "./store";

const MAX_FILES = 50_000;

export interface CreateJobOptions {
  origin: "dashboard" | "shell";
  /** Directory inside the project the script starts in. */
  cwd?: string;
  retryOf?: string;
}

export class Jobs {
  constructor(
    private readonly options: {
      store: JobStore;
      queue: Queue;
      projects: Projects;
      reserveBytes: number;
    },
  ) {}

  view(record: JobRecord): VivadoJob {
    return this.options.store.view(record);
  }

  require(id: string): JobRecord {
    const record = this.options.store.get(id);
    if (!record) throw new AgentError(404, "NOT_FOUND", "No such job");
    return record;
  }

  list(query: z.output<typeof vivadoJobListQuerySchema>): VivadoJobList {
    const wanted = query.q?.trim().toLowerCase();
    const matches = this.options.store.list().filter((record) => {
      if (query.project && record.project !== query.project) return false;
      if (query.status && record.status !== query.status) return false;
      if (query.flow && record.flow !== query.flow) return false;
      if (!wanted) return true;
      return [
        record.id,
        record.label,
        record.project,
        record.command,
        record.argv.join(" "),
        record.git?.commit,
        record.git?.branch,
        record.git?.subject,
      ].some((value) => value?.toLowerCase().includes(wanted));
    });
    // The last job seen, not an offset: new jobs arrive at the front.
    const [created, id] = query.before?.split("_") ?? [];
    const start =
      created && id
        ? matches.findIndex(
            (record) =>
              record.created < Number(created) ||
              (record.created === Number(created) && record.id < id),
          )
        : 0;
    const page = start < 0 ? [] : matches.slice(start, start + query.limit);
    const last = page.at(-1);
    return {
      jobs: page.map((record) => this.view(record)),
      nextBefore:
        last && start + page.length < matches.length
          ? `${last.created}_${last.id}`
          : null,
    };
  }

  async create(
    input: z.output<typeof createVivadoJobInputSchema>,
    options: CreateJobOptions,
  ): Promise<VivadoJob> {
    const { projects, store, queue } = this.options;
    const saved = await projects.design(input.projectId);
    const design = { ...saved, ...input.design };
    await this.requireSpace();

    const id = randomBytes(16).toString("hex");
    const directory = store.directory(id);
    const work = join(directory, "work");
    await mkdir(work, { recursive: true, mode: 0o700 });
    try {
      const [git] = await Promise.all([
        projects.git(input.projectId),
        projects.snapshot(input.projectId, work),
      ]);
      const resolved = await resolvePlan(work, input.flow, design);
      await this.writeScript(directory, resolved.plan);
      const record = await store.create(
        jobRecordSchema.parse({
          id,
          argv: resolved.plan.argv,
          tool: resolved.plan.tool,
          command: resolved.plan.command,
          status: "queued",
          created: Date.now() / 1_000,
          cwd: options.cwd ?? "",
          project: input.projectId,
          flow: input.flow,
          label: input.label ?? null,
          origin: options.origin,
          design: resolved.design,
          git,
          order: input.next ? queue.frontOrder() : null,
          timeoutMinutes: input.timeoutMinutes,
          retryOf: options.retryOf ?? null,
        }),
      );
      return this.view(record);
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  /** The same design again, on the project's files as they are now. */
  async retry(id: string): Promise<VivadoJob> {
    const record = this.require(id);
    if (isVivadoJobActive(record.status)) {
      throw new AgentError(409, "STILL_ACTIVE", "The job has not ended");
    }
    if (!record.project || !record.design) {
      throw new AgentError(
        409,
        "NOT_REPEATABLE",
        "Sent from the Mac; submit the folder again",
      );
    }
    return this.create(
      {
        projectId: record.project,
        flow: record.flow,
        label: record.label ?? undefined,
        design: record.design,
        next: false,
        timeoutMinutes: record.timeoutMinutes,
      },
      {
        origin: "dashboard",
        cwd: record.cwd,
        retryOf: record.id,
      },
    );
  }

  async remove(id: string): Promise<void> {
    const record = this.require(id);
    if (isVivadoJobActive(record.status)) {
      throw new AgentError(409, "STILL_ACTIVE", "Cancel the job first");
    }
    await this.options.store.remove(id);
  }

  async disk() {
    const { bavail, blocks, bsize } = await statfs(this.options.store.root);
    return {
      freeBytes: bavail * bsize,
      totalBytes: blocks * bsize,
      reserveBytes: this.options.reserveBytes,
    };
  }

  private async requireSpace(): Promise<void> {
    const { freeBytes, reserveBytes } = await this.disk();
    if (freeBytes < reserveBytes) {
      throw new AgentError(
        507,
        "DISK_FULL",
        `Less than ${Math.round(reserveBytes / 1024 ** 3)} GB free`,
      );
    }
  }

  private async writeScript(directory: string, plan: FlowPlan) {
    const folder = join(directory, "script");
    await mkdir(folder, { recursive: true });
    if (plan.script) {
      await writeFile(join(folder, plan.script.name), plan.script.content);
    }
  }
}

/** A top nobody chose is filled in only when there is exactly one candidate. */
async function resolvePlan(
  work: string,
  flow: VivadoJob["flow"],
  given: VivadoDesign,
): Promise<{ plan: FlowPlan; design: VivadoDesign }> {
  if (flow === "script") {
    const nothing = { sources: [], constraints: [], simSources: [], ip: [] };
    return { plan: planFlow(flow, given, nothing), design: given };
  }
  const { files } = await walk(work, { limit: MAX_FILES });
  const { matched, designFacts, simFacts } = await matchDesign(
    work,
    files,
    given,
  );
  const design = { ...given };
  if (!design.top && !design.xpr) {
    const tops = findTops(designFacts);
    if (tops.length === 1) design.top = tops[0] ?? null;
  }
  if (flow === "sim" && !design.simTop) {
    const own = new Set(simFacts.flatMap((file) => file.modules));
    const tops = findTops([...simFacts, ...designFacts]).filter((name) =>
      own.has(name),
    );
    if (tops.length === 1) design.simTop = tops[0] ?? null;
  }
  return { plan: planFlow(flow, design, matched), design };
}
