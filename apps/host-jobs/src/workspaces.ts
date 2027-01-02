import { lstatSync } from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  type CreateHostWorkspaceInput,
  type HostWorkspace,
  type HostWorkspaceCreated,
  hostWorkspaceIdSchema,
  isHostJobActive,
} from "@repo/schemas/cloud";
import type { Paths } from "./config";
import { AgentError } from "./errors";
import type { Queue } from "./queue";
import type { JobStore } from "./store";
import type { Units } from "./units";

const PURGE_MS = 30 * 60_000;

export class Workspaces {
  constructor(
    private readonly options: {
      paths: Paths;
      store: JobStore;
      queue: Queue;
      units: Pick<Units, "active" | "start">;
      log: (message: string, error: unknown) => void;
    },
  ) {}

  path(id: string): string {
    return join(this.options.paths.workspaces, hostWorkspaceIdSchema.parse(id));
  }

  require(id: string): string {
    const known =
      hostWorkspaceIdSchema.safeParse(id).success &&
      // Not a link, which would take the file guard with it.
      lstatSync(this.path(id), { throwIfNoEntry: false })?.isDirectory();
    if (!known) throw new AgentError(404, "NOT_FOUND", "No such workspace");
    return this.path(id);
  }

  async get(id: string): Promise<HostWorkspace> {
    const found = await stat(this.require(id));
    const { store, queue } = this.options;
    const jobs = store.list().filter((job) => job.workspaceId === id);
    return {
      id,
      createdAt: found.birthtime.toISOString(),
      activeJobs: jobs.filter((job) => isHostJobActive(job.status)).length,
      lastJob: jobs[0] ? queue.view(jobs[0]) : null,
    };
  }

  async list(): Promise<HostWorkspace[]> {
    const names = (
      await readdir(this.options.paths.workspaces, { withFileTypes: true })
    )
      .filter(
        (entry) =>
          entry.isDirectory() &&
          hostWorkspaceIdSchema.safeParse(entry.name).success,
      )
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    return Promise.all(names.map((name) => this.get(name)));
  }

  async create(input: CreateHostWorkspaceInput): Promise<HostWorkspaceCreated> {
    const { queue } = this.options;
    await mkdir(this.path(input.id), { mode: 0o770 }).catch(
      (error: unknown) => {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "EEXIST"
        )
          throw new AgentError(409, "EXISTS", "The workspace exists");
        throw error;
      },
    );
    const cloneJob = input.repository
      ? await queue.submit(
          {
            workspaceId: input.id,
            // The schema refuses quotes and spaces in the URL.
            command: `git clone --progress -- '${input.repository}' .`,
            label: "clone",
            cpus: 2,
            memoryGb: 2,
            timeoutMinutes: 120,
            front: true,
          },
          { clone: true },
        )
      : null;
    return {
      workspace: await this.get(input.id),
      cloneJob: cloneJob && queue.view(cloneJob),
    };
  }

  async remove(id: string): Promise<void> {
    const path = this.require(id);
    const { queue, paths } = this.options;
    await queue.exclusive(async () => {
      if ((await this.get(id)).activeJobs > 0) {
        throw new AgentError(409, "IN_USE", "A job still uses the workspace");
      }
      await rename(path, join(paths.trash, crypto.randomUUID()));
    });
    void this.emptyTrash();
  }

  /** The files belong to the jobs' user, so a unit of that user deletes them. */
  async emptyTrash(): Promise<void> {
    const { paths, units, log } = this.options;
    try {
      const names = await readdir(paths.trash);
      if (names.length === 0) return;
      const id = crypto.randomUUID().replaceAll("-", "");
      await mkdir(join(paths.jobs, id), { mode: 0o750 });
      await units.start(
        {
          id,
          cwd: paths.trash,
          command: "find . -mindepth 2 -delete",
          interactive: false,
        },
        { cpus: 1, memoryGb: 1, weight: 10 },
      );
      const deadline = Date.now() + PURGE_MS;
      while ((await units.active([id])).has(id)) {
        if (Date.now() > deadline) throw new Error("still deleting");
        await Bun.sleep(1_000);
      }
      await rm(join(paths.jobs, id), { recursive: true, force: true });
      for (const name of names) {
        await rmdir(join(paths.trash, name)).catch((error: unknown) =>
          log(`trash/${name} is still on disk`, error),
        );
      }
    } catch (error) {
      log("a deleted workspace is still on disk", error);
    }
  }
}
