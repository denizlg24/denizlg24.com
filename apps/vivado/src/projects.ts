import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import {
  type CreateVivadoProjectInput,
  type VivadoDesign,
  type VivadoDesignPatch,
  type VivadoFile,
  type VivadoGit,
  type VivadoProject,
  type VivadoProjectFiles,
  vivadoDesignSchema,
  vivadoProjectIdSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";
import type { Containers } from "./containers";
import { AgentError } from "./errors";
import {
  isMissing,
  matchGlobs,
  readTextIfSmall,
  resolveForWrite,
  resolveInside,
  walk,
  writeAtomic,
} from "./files";
import type { MatchedFiles } from "./flow";
import { type Git, repositoryName } from "./git";
import { compileOrder, findTops, readFacts, type SourceFacts } from "./scan";
import type { JobStore } from "./store";

const MAX_FILES = 5_000;
const MAX_SCAN_BYTES = 1024 * 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
const GIT_TTL_MS = 10_000;

const metaSchema = z.object({
  state: z.enum(["ready", "cloning", "failed"]).default("ready"),
  error: z.string().nullable().default(null),
  design: vivadoDesignSchema.default(() => vivadoDesignSchema.parse({})),
  createdAt: z.string().nullable().default(null),
});
type Meta = z.infer<typeof metaSchema>;

/** Not inside the project directory, which the shell and its tools can write. */
export class Projects {
  private readonly metaWrites = new Map<string, Promise<void>>();
  private readonly gitCache = new Map<
    string,
    { at: number; value: Promise<VivadoGit | null> }
  >();

  constructor(
    private readonly options: {
      root: string;
      metaRoot: string;
      git: Git;
      jobs: JobStore;
      containers: Pick<Containers, "snapshot">;
      log: (message: string, error: unknown) => void;
    },
  ) {}

  directory(id: string): string {
    return join(this.options.root, vivadoProjectIdSchema.parse(id));
  }

  private metaPath(id: string): string {
    return join(
      this.options.metaRoot,
      `${vivadoProjectIdSchema.parse(id)}.json`,
    );
  }

  private async meta(id: string): Promise<Meta> {
    try {
      return metaSchema.parse(
        JSON.parse(await readFile(this.metaPath(id), "utf8")),
      );
    } catch (error) {
      if (!isMissing(error)) this.options.log(`unreadable meta ${id}`, error);
      return metaSchema.parse({});
    }
  }

  /** One at a time per project, each on top of the last. */
  private saveMeta(
    id: string,
    change: (current: Meta) => Partial<Meta>,
  ): Promise<void> {
    const write = (this.metaWrites.get(id) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const current = await this.meta(id);
        await writeAtomic(
          this.metaPath(id),
          JSON.stringify({ ...current, ...change(current) }),
        );
      });
    this.metaWrites.set(id, write);
    return write.finally(() => {
      if (this.metaWrites.get(id) === write) this.metaWrites.delete(id);
    });
  }

  async start(): Promise<void> {
    await mkdir(this.options.metaRoot, { recursive: true, mode: 0o700 });
    for (const id of await this.ids()) {
      if ((await this.meta(id)).state === "cloning") {
        await this.saveMeta(id, () => ({
          state: "failed",
          error: "Interrupted by a restart",
        }));
      }
    }
    for (const name of await readdir(this.options.root)) {
      if (name.startsWith(".deleted-")) this.discard(name);
    }
  }

  private discard(name: string): void {
    void rm(join(this.options.root, name), {
      recursive: true,
      force: true,
    }).catch((error: unknown) => this.options.log(`delete ${name}`, error));
  }

  private async ids(): Promise<string[]> {
    const entries = await readdir(this.options.root, { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          vivadoProjectIdSchema.safeParse(entry.name).success,
      )
      .map((entry) => entry.name);
  }

  async require(id: string): Promise<void> {
    const found = await lstat(this.directory(id)).catch(() => null);
    if (!found?.isDirectory()) {
      throw new AgentError(404, "NOT_FOUND", "No such project");
    }
  }

  invalidate(id: string): void {
    this.gitCache.delete(id);
  }

  git(id: string): Promise<VivadoGit | null> {
    const cached = this.gitCache.get(id);
    if (cached && Date.now() - cached.at < GIT_TTL_MS) return cached.value;
    const value = this.options.git.status(id).catch((error: unknown) => {
      this.options.log(`git status ${id}`, error);
      return null;
    });
    this.gitCache.set(id, { at: Date.now(), value });
    return value;
  }

  async list(): Promise<VivadoProject[]> {
    const projects = await Promise.all(
      (await this.ids()).map((id) => this.get(id)),
    );
    const activity = (project: VivadoProject) =>
      project.lastJob?.createdAt ?? project.createdAt;
    return projects.sort((left, right) =>
      activity(right).localeCompare(activity(left)),
    );
  }

  async get(id: string): Promise<VivadoProject> {
    await this.require(id);
    const { jobs } = this.options;
    const [meta, created] = await Promise.all([
      this.meta(id),
      stat(this.directory(id)),
    ]);
    const own = jobs.list().filter((record) => record.project === id);
    const last = own[0];
    return {
      id,
      state: meta.state,
      error: meta.error,
      git: meta.state === "ready" ? await this.git(id) : null,
      design: meta.design,
      createdAt: meta.createdAt ?? created.birthtime.toISOString(),
      lastJob: last ? jobs.view(last) : null,
      jobCount: own.length,
    };
  }

  async create(input: CreateVivadoProjectInput): Promise<VivadoProject> {
    const { git } = this.options;
    const parsed = vivadoProjectIdSchema.safeParse(
      input.id ?? repositoryName(input.repository ?? ""),
    );
    if (!parsed.success) {
      throw new AgentError(422, "NAME_REQUIRED", "Name the project");
    }
    const id = parsed.data;
    try {
      await mkdir(this.directory(id), { mode: 0o755 });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        throw new AgentError(409, "PROJECT_EXISTS", `${id} already exists`);
      throw error;
    }
    const { repository } = input;
    await rm(this.metaPath(id), { force: true });
    await this.saveMeta(id, () => ({
      state: repository ? "cloning" : "ready",
      createdAt: new Date().toISOString(),
      design: vivadoDesignSchema.parse(input.design ?? {}),
    }));
    if (!repository) {
      await git.init(id);
      return this.get(id);
    }
    void git
      .clone(id, repository, input.ref)
      .then(() => this.guess(id))
      .then(
        (guess) =>
          // The design may have been edited while this ran.
          this.saveMeta(id, ({ design }) => ({
            state: "ready",
            error: null,
            design: {
              ...design,
              xpr: design.xpr ?? guess.xpr,
              top: design.top ?? guess.top,
              simTop: design.simTop ?? guess.simTop,
              script: design.script ?? guess.script,
            },
          })),
        (error: unknown) =>
          this.saveMeta(id, () => ({
            state: "failed",
            error: error instanceof Error ? error.message : String(error),
          })),
      )
      .then(() => this.invalidate(id))
      .catch((error: unknown) => this.options.log(`clone ${id}`, error));
    return this.get(id);
  }

  /** What the repository leaves no doubt about. */
  private async guess(
    id: string,
  ): Promise<Pick<VivadoDesign, "xpr" | "top" | "simTop" | "script">> {
    const found = await this.files(id);
    const only = (names: readonly string[]) =>
      names.length === 1 ? (names[0] ?? null) : null;
    return {
      xpr: only(found.xprs),
      top: only(found.tops),
      simTop: only(found.simTops),
      script: only(found.scripts),
    };
  }

  async update(id: string, patch: VivadoDesignPatch): Promise<VivadoProject> {
    await this.require(id);
    await this.saveMeta(id, ({ design }) => ({
      design: { ...design, ...patch },
    }));
    return this.get(id);
  }

  async design(id: string): Promise<VivadoDesign> {
    await this.require(id);
    const meta = await this.meta(id);
    if (meta.state !== "ready") {
      throw new AgentError(
        409,
        "PROJECT_NOT_READY",
        meta.error ?? "The project is still cloning",
      );
    }
    return meta.design;
  }

  async pull(id: string, ref?: string): Promise<VivadoProject> {
    await this.design(id);
    try {
      await this.options.git.pull(id, ref);
    } finally {
      this.invalidate(id);
    }
    return this.get(id);
  }

  async branches(id: string) {
    await this.design(id);
    return this.options.git.branches(id);
  }

  async remove(id: string): Promise<void> {
    await this.require(id);
    if ((await this.meta(id)).state === "cloning") {
      throw new AgentError(409, "PROJECT_NOT_READY", "Still cloning");
    }
    // Renamed first, so a large tree leaves the list at once.
    const doomed = `.deleted-${id}-${Date.now()}`;
    await rename(this.directory(id), join(this.options.root, doomed));
    await rm(this.metaPath(id), { force: true });
    this.invalidate(id);
    this.discard(doomed);
  }

  /** A copy for a job or a console: later edits do not reach it. */
  snapshot(id: string, destination: string): Promise<void> {
    return this.options.containers.snapshot(
      vivadoProjectIdSchema.parse(id),
      destination,
    );
  }

  async files(id: string): Promise<VivadoProjectFiles> {
    const { design } = await this.meta(id);
    await this.require(id);
    const root = this.directory(id);
    const { files, truncated } = await walk(root, { limit: MAX_FILES });
    const paths = files.map((file) => file.path);
    const { matched, designFacts, simFacts } = await matchDesign(
      root,
      files,
      design,
    );
    const own = new Set(simFacts.flatMap((file) => file.modules));
    return {
      files,
      truncated,
      tops: findTops(designFacts),
      simTops: findTops([...simFacts, ...designFacts]).filter((name) =>
        own.has(name),
      ),
      xprs: paths.filter((path) => path.endsWith(".xpr")),
      scripts: paths.filter(
        (path) => path.endsWith(".tcl") && !/\.(gen|srcs)\//.test(path),
      ),
      matched,
    };
  }

  async readText(id: string, path: string): Promise<string> {
    await this.require(id);
    const target = await resolveInside(this.directory(id), path);
    if (!(await stat(target)).isFile()) {
      throw new AgentError(404, "NOT_FOUND", "No such file");
    }
    const text = await readTextIfSmall(target, MAX_TEXT_BYTES);
    if (text === null) {
      throw new AgentError(413, "TOO_LARGE", "Larger than 1 MB");
    }
    if (text.includes("\0")) {
      throw new AgentError(415, "BINARY_FILE", "Not a text file");
    }
    return text;
  }

  async write(id: string, path: string, body: Request): Promise<VivadoFile> {
    await this.require(id);
    if (path.split("/")[0] === ".git") {
      throw new AgentError(400, "INVALID_PATH", "Not inside .git");
    }
    const target = await resolveForWrite(this.directory(id), path);
    const temporary = `${target}.${crypto.randomUUID()}.part`;
    const file = Bun.file(temporary).writer();
    let bytes = 0;
    try {
      if (body.body) {
        for await (const chunk of body.body) {
          bytes += chunk.byteLength;
          if (bytes > MAX_UPLOAD_BYTES) {
            throw new AgentError(413, "TOO_LARGE", "Larger than 256 MB");
          }
          file.write(chunk);
          await file.flush();
        }
      }
      await file.end();
      const mode = (await stat(target).catch(() => null))?.mode ?? 0o644;
      await chmod(temporary, mode & 0o777);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    this.invalidate(id);
    const written = await stat(target);
    return {
      path,
      bytes: written.size,
      modifiedAt: written.mtime.toISOString(),
    };
  }

  async removeFile(id: string, path: string): Promise<void> {
    await this.require(id);
    if (path.split("/")[0] === ".git") {
      throw new AgentError(400, "INVALID_PATH", "Not inside .git");
    }
    const target = await resolveInside(this.directory(id), path);
    if (!(await stat(target)).isFile()) {
      throw new AgentError(409, "NOT_A_FILE", "Not a regular file");
    }
    await rm(target);
    this.invalidate(id);
  }
}

/** Resolves a design's globs against `root`, sources in compile order. */
export async function matchDesign(
  root: string,
  files: readonly VivadoFile[],
  design: VivadoDesign,
): Promise<{
  matched: MatchedFiles;
  designFacts: SourceFacts[];
  simFacts: SourceFacts[];
}> {
  const paths = files.map((file) => file.path);
  const simSources = matchGlobs(paths, design.simSources).filter((path) =>
    /\.(sv|v|vhdl?)$/i.test(path),
  );
  const simulated = new Set(simSources);
  const sources = matchGlobs(paths, design.sources).filter(
    (path) => !simulated.has(path),
  );
  const facts = async (wanted: readonly string[]) => {
    const read: SourceFacts[] = [];
    for (const path of wanted) {
      const text = /\.(svh?|vh?|vhdl?)$/i.test(path)
        ? await readTextIfSmall(join(root, path), MAX_SCAN_BYTES)
        : null;
      read.push(readFacts(path, text ?? ""));
    }
    return read;
  };
  const designFacts = await facts(sources);
  const simFacts = await facts(simSources);
  return {
    matched: {
      sources: compileOrder(designFacts),
      constraints: matchGlobs(paths, design.constraints),
      simSources: compileOrder(simFacts),
      ip: matchGlobs(paths, design.ip),
    },
    designFacts,
    simFacts,
  };
}
