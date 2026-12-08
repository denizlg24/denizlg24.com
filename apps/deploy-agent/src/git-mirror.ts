import { mkdir, readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";

import { type Exec, execOrThrow } from "./exec";

/**
 * Git will happily block on a credential prompt for a private repo, and a clone
 * that hangs until its own deadline looks nothing like "no access".
 */
export const GIT_ENV: Record<string, string> = {
  GIT_TERMINAL_PROMPT: "0",
  GIT_ASKPASS: "",
  GIT_CONFIG_NOSYSTEM: "1",
  GCM_INTERACTIVE: "never",
};

export const GIT_FLAGS = [
  "-c",
  "credential.helper=",
  "-c",
  "init.defaultBranch=main",
];

/**
 * No background gc or maintenance: git forks one after a fetch, and it would
 * race the next fetch for the repository's locks. `prune` is the only collector.
 */
const MIRROR_FLAGS = [
  ...GIT_FLAGS,
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
];

const SHA_REF_PREFIX = "refs/forge/";
const NAME_PART = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA = /^[0-9a-f]{40}$/;
const TMP_INFIX = ".tmp-";
/** Output a damaged object store produces; anything else is the network or auth. */
const CORRUPTION =
  /corrupt|bad object|loose object|not a git repository|index-pack|packfile|unable to read/i;

export const DEFAULT_MIRROR_KEEP_SHAS = 20;
export const DEFAULT_MIRROR_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1_000;

export interface GitMirrorOptions {
  root: string;
  exec: Exec;
  /** Commits kept reachable per repository by a prune. */
  keepShas?: number;
  /** A repository nothing has fetched or checked out for this long is removed. */
  maxAgeMs?: number;
  now?: () => number;
}

export interface MirrorCheckoutInput {
  owner: string;
  name: string;
  sha: string;
  /** Used only when the server refuses a fetch by commit. */
  ref: string;
  cloneUrl: string;
  /** Empty or absent; becomes the deployment's private working tree. */
  destination: string;
  signal: AbortSignal;
  onOutput?: (chunk: string) => void;
  note?: (message: string) => void;
}

export interface MirrorPruneReport {
  repositories: number;
  removedRepositories: string[];
  removedShas: number;
  skippedBusy: string[];
  removedTemporary: number;
  failures: string[];
}

/** Resolves once the previous holder of the same key has finished. */
class KeyedMutex {
  readonly #tails = new Map<string, Promise<void>>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (this.#tails.get(key) === tail) this.#tails.delete(key);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One bare repository per GitHub repository, shared by every build of it.
 *
 * A monorepo push queues one deployment per project and each used to clone the
 * whole tree over the network onto the build disk; with a mirror, only the
 * commits the mirror does not already hold are fetched, once, and every build
 * gets its working tree out of the local object store.
 *
 * What makes sharing safe:
 *
 * - **Workspaces are private.** A deployment's `.git` is its own, borrowing the
 *   mirror's objects read-only through `objects/info/alternates`. Nixpacks and
 *   build scripts write into the working tree and index freely; none of it
 *   reaches the mirror or another build.
 * - **Fetches are serialised per repository, and deduplicated per commit.**
 *   Shallow fetches of different commits contend on `shallow.lock`, so they
 *   queue; a build for a commit the mirror already holds (the same sha built
 *   for several targets, or a retry) finds it present once its turn comes and
 *   fetches nothing.
 * - **A crash leaves nothing half-written.** A mirror is created under a
 *   temporary name and renamed into place, git publishes refs only after a
 *   fetch has fully landed, and the first use of a mirror after a start deletes
 *   lock files a killed process left behind. A mirror whose object store fails
 *   to read is discarded and fetched again once.
 * - **Growth is bounded.** Every fetched commit is anchored by a
 *   `refs/forge/<sha>` ref; `prune` keeps the newest few, collects the rest, and
 *   drops repositories nothing has touched for a month. A repository with a
 *   build in flight is skipped, because that build's `alternates` point into
 *   its object store.
 */
export class GitMirror {
  readonly #root: string;
  readonly #exec: Exec;
  readonly #keepShas: number;
  readonly #maxAgeMs: number;
  readonly #now: () => number;
  readonly #mutex = new KeyedMutex();
  readonly #leases = new Map<string, number>();
  readonly #checked = new Set<string>();

  constructor(options: GitMirrorOptions) {
    this.#root = options.root;
    this.#exec = options.exec;
    this.#keepShas = options.keepShas ?? DEFAULT_MIRROR_KEEP_SHAS;
    this.#maxAgeMs = options.maxAgeMs ?? DEFAULT_MIRROR_MAX_AGE_MS;
    this.#now = options.now ?? Date.now;
  }

  #key(owner: string, name: string): string {
    if (!NAME_PART.test(owner) || !NAME_PART.test(name)) {
      throw new Error(`Repository ${owner}/${name} is not a valid GitHub name`);
    }
    return `${owner.toLowerCase()}/${name.toLowerCase()}`;
  }

  #path(key: string): string {
    return join(this.#root, `${key}.git`);
  }

  /**
   * Puts `sha` in `destination` and returns the lease that keeps its object
   * store alive. The caller releases it when the workspace is deleted.
   */
  async checkout(input: MirrorCheckoutInput): Promise<() => void> {
    if (!SHA.test(input.sha)) {
      throw new Error("Commit is not a full 40-character sha");
    }
    const key = this.#key(input.owner, input.name);
    const mirror = this.#path(key);

    // Leased before the fetch, not after: a prune must not slip between the
    // fetch landing and the workspace pointing at it.
    this.#leases.set(key, (this.#leases.get(key) ?? 0) + 1);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      const remaining = (this.#leases.get(key) ?? 1) - 1;
      if (remaining <= 0) this.#leases.delete(key);
      else this.#leases.set(key, remaining);
    };

    try {
      await this.#mutex.run(key, () => this.#ensureCommit(key, mirror, input));
      await this.#materialise(mirror, input);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  async #git(
    cwd: string,
    description: string,
    args: readonly string[],
    input: Pick<MirrorCheckoutInput, "signal" | "onOutput">,
    timeoutMs: number,
  ) {
    return execOrThrow(this.#exec, description, {
      command: ["git", ...MIRROR_FLAGS, ...args],
      cwd,
      env: GIT_ENV,
      signal: input.signal,
      timeoutMs,
      onOutput: input.onOutput,
    });
  }

  async #hasCommit(mirror: string, sha: string, signal: AbortSignal) {
    const result = await this.#exec({
      command: ["git", "cat-file", "-e", `${sha}^{commit}`],
      cwd: mirror,
      env: GIT_ENV,
      signal,
      timeoutMs: 30_000,
    });
    return result.exitCode === 0;
  }

  async #ensureCommit(
    key: string,
    mirror: string,
    input: MirrorCheckoutInput,
  ): Promise<void> {
    await this.#ensureRepository(key, mirror, input);
    await this.#touch(mirror);
    if (await this.#hasCommit(mirror, input.sha, input.signal)) {
      input.note?.(`commit ${input.sha.slice(0, 7)} is already in the mirror`);
      await this.#anchor(mirror, input);
      return;
    }
    try {
      await this.#fetch(mirror, input);
    } catch (error) {
      if (!CORRUPTION.test(errorMessage(error))) throw error;
      input.note?.("mirror is damaged; discarding it and fetching again");
      await rm(mirror, { recursive: true, force: true });
      this.#checked.delete(key);
      await this.#ensureRepository(key, mirror, input);
      await this.#fetch(mirror, input);
    }
    await this.#anchor(mirror, input);
  }

  async #ensureRepository(
    key: string,
    mirror: string,
    input: Pick<MirrorCheckoutInput, "signal">,
  ): Promise<void> {
    const present = await stat(join(mirror, "HEAD")).then(
      () => true,
      () => false,
    );
    if (!present) {
      const parent = join(mirror, "..");
      await mkdir(parent, { recursive: true });
      const staging = `${mirror}${TMP_INFIX}${process.pid}-${this.#now()}`;
      await rm(staging, { recursive: true, force: true });
      try {
        await this.#git(
          parent,
          "git init mirror",
          ["init", "--quiet", "--bare", staging],
          input,
          60_000,
        );
        await rm(mirror, { recursive: true, force: true });
        await rename(staging, mirror);
      } catch (error) {
        await rm(staging, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
      this.#checked.add(key);
      return;
    }
    if (this.#checked.has(key)) return;
    // Only this process writes the mirror and it holds the repository's mutex,
    // so a lock file here belongs to a process that was killed mid-write.
    await this.#removeStaleLocks(mirror);
    this.#checked.add(key);
  }

  async #removeStaleLocks(mirror: string): Promise<void> {
    const walk = async (directory: string): Promise<void> => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(
        () => [],
      );
      for (const entry of entries) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "objects") continue;
          await walk(path);
        } else if (entry.name.endsWith(".lock") || entry.name === "gc.pid") {
          await rm(path, { force: true });
        }
      }
    };
    await walk(mirror);
    // Pack leftovers of a fetch that never finished.
    const packDirectory = join(mirror, "objects", "pack");
    for (const name of await readdir(packDirectory).catch(() => [])) {
      if (name.startsWith("tmp_pack_")) {
        await rm(join(packDirectory, name), { force: true });
      }
    }
  }

  async #fetch(mirror: string, input: MirrorCheckoutInput): Promise<void> {
    input.note?.(
      `fetching ${input.owner}/${input.name} at ${input.sha.slice(0, 7)} into the mirror`,
    );
    // The commit, not the branch: the branch may have moved between the webhook
    // and this build, and a deployment that claims one commit while running
    // another is the worst kind of wrong. No remote is added, so the token
    // never lands in the mirror's config.
    const bySha = await this.#exec({
      command: [
        "git",
        ...MIRROR_FLAGS,
        "fetch",
        "--depth",
        "1",
        input.cloneUrl,
        input.sha,
      ],
      cwd: mirror,
      env: GIT_ENV,
      signal: input.signal,
      timeoutMs: 600_000,
      onOutput: input.onOutput,
    });
    if (bySha.exitCode === 0) return;
    if (bySha.aborted) throw new Error("git fetch cancelled");
    if (bySha.timedOut) throw new Error("git fetch timed out");
    if (CORRUPTION.test(`${bySha.stderr}\n${bySha.stdout}`)) {
      throw new Error(
        `git fetch failed: ${(bySha.stderr || bySha.stdout).trim().slice(-500)}`,
      );
    }
    // Some servers refuse a bare-SHA want. The branch fetch still has to
    // contain the requested commit, which the check after it enforces.
    input.note?.("fetching by ref; the server refused a fetch by commit");
    await this.#git(
      mirror,
      "git fetch",
      [
        "fetch",
        "--depth",
        "1",
        input.cloneUrl,
        input.ref.replace(/^refs\/(heads|tags)\//, ""),
      ],
      input,
      600_000,
    );
    if (!(await this.#hasCommit(mirror, input.sha, input.signal))) {
      throw new Error(
        `The fetched ref does not contain commit ${input.sha.slice(0, 7)}`,
      );
    }
  }

  /** What keeps the commit's objects out of a gc, and what a prune counts. */
  async #anchor(
    mirror: string,
    input: Pick<MirrorCheckoutInput, "sha" | "signal" | "onOutput">,
  ): Promise<void> {
    await this.#git(
      mirror,
      "git update-ref",
      ["update-ref", `${SHA_REF_PREFIX}${input.sha}`, input.sha],
      input,
      30_000,
    );
  }

  async #touch(mirror: string): Promise<void> {
    const moment = new Date(this.#now());
    await utimes(mirror, moment, moment).catch(() => {});
  }

  async #materialise(
    mirror: string,
    input: MirrorCheckoutInput,
  ): Promise<void> {
    const { destination } = input;
    await mkdir(destination, { recursive: true });
    await this.#git(
      destination,
      "git init",
      ["init", "--quiet"],
      input,
      60_000,
    );
    // Read-only borrowing of the mirror's objects; everything the build writes
    // lands in this directory's own `.git`.
    const alternates = join(destination, ".git", "objects", "info");
    await mkdir(alternates, { recursive: true });
    await Bun.write(
      join(alternates, "alternates"),
      `${join(mirror, "objects")}\n`,
    );
    const shallow = Bun.file(join(mirror, "shallow"));
    if (await shallow.exists()) {
      await Bun.write(join(destination, ".git", "shallow"), shallow);
    }
    await this.#git(
      destination,
      "git checkout",
      ["checkout", "--quiet", "--detach", input.sha],
      input,
      120_000,
    );
  }

  /**
   * Keeps the newest commits per repository, collects the rest and drops
   * repositories gone cold. Intended for the GC pass; safe to call any time.
   */
  async prune(): Promise<MirrorPruneReport> {
    const report: MirrorPruneReport = {
      repositories: 0,
      removedRepositories: [],
      removedShas: 0,
      skippedBusy: [],
      removedTemporary: 0,
      failures: [],
    };
    const owners = await readdir(this.#root, { withFileTypes: true }).catch(
      () => [],
    );
    const signal = new AbortController().signal;
    for (const owner of owners) {
      if (!owner.isDirectory()) continue;
      const entries = await readdir(join(this.#root, owner.name), {
        withFileTypes: true,
      }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const path = join(this.#root, owner.name, entry.name);
        if (entry.name.includes(TMP_INFIX)) {
          // Staging directories of an init that never finished; one in
          // progress belongs to this process's mutex, which is held for it.
          const stale = await stat(path).then(
            (info) => this.#now() - info.mtimeMs > 60 * 60 * 1_000,
            () => false,
          );
          if (stale) {
            await rm(path, { recursive: true, force: true });
            report.removedTemporary += 1;
          }
          continue;
        }
        if (!entry.name.endsWith(".git")) continue;
        const key = `${owner.name}/${entry.name.slice(0, -".git".length)}`;
        report.repositories += 1;
        await this.#mutex
          .run(key, () => this.#pruneOne(key, path, signal, report))
          .catch((error: unknown) => {
            report.failures.push(`${key}: ${errorMessage(error)}`);
          });
      }
    }
    return report;
  }

  async #pruneOne(
    key: string,
    path: string,
    signal: AbortSignal,
    report: MirrorPruneReport,
  ): Promise<void> {
    if ((this.#leases.get(key) ?? 0) > 0) {
      report.skippedBusy.push(key);
      return;
    }
    const lastUsed = await stat(path).then(
      (info) => info.mtimeMs,
      () => this.#now(),
    );
    if (this.#now() - lastUsed > this.#maxAgeMs) {
      await rm(path, { recursive: true, force: true });
      this.#checked.delete(key);
      report.removedRepositories.push(key);
      return;
    }
    const listed = await execOrThrow(this.#exec, "git for-each-ref", {
      command: [
        "git",
        "for-each-ref",
        "--sort=-committerdate",
        "--format=%(refname)",
        SHA_REF_PREFIX,
      ],
      cwd: path,
      env: GIT_ENV,
      signal,
      timeoutMs: 60_000,
    });
    const stale = listed.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(this.#keepShas);
    for (const ref of stale) {
      await execOrThrow(this.#exec, "git update-ref -d", {
        command: ["git", "update-ref", "-d", ref],
        cwd: path,
        env: GIT_ENV,
        signal,
        timeoutMs: 30_000,
      });
    }
    report.removedShas += stale.length;
    if (stale.length === 0) return;
    await execOrThrow(this.#exec, "git gc", {
      command: ["git", ...MIRROR_FLAGS, "gc", "--quiet", "--prune=now"],
      cwd: path,
      env: GIT_ENV,
      signal,
      timeoutMs: 600_000,
    });
  }
}
