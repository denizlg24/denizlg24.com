import type { VivadoGit, VivadoRepositories } from "@repo/schemas/cloud";
import { z } from "zod";
import { type Containers, SHELL_CONTAINER } from "./containers";
import { AgentError } from "./errors";
import type { Exec, ExecResult } from "./exec";

const CLONE_TIMEOUT_MS = 15 * 60_000;
const REPOSITORIES_TTL_MS = 5 * 60_000;

const repositoryListSchema = z.array(
  z.object({
    nameWithOwner: z.string(),
    description: z.string().nullable(),
    isPrivate: z.boolean(),
    pushedAt: z.string().nullable(),
  }),
);

export function remoteUrl(repository: string): string {
  return /^(https:|git@)/.test(repository)
    ? repository
    : `https://github.com/${repository}.git`;
}

/** The directory `git clone` would pick, made safe as a project id. */
export function repositoryName(repository: string): string {
  const last = repository.replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "";
  return last
    .replace(/\.git$/, "")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 100);
}

export function parseStatus(
  porcelain: string,
  subject: string,
  remote: string,
): VivadoGit {
  const field = (name: string) =>
    new RegExp(`^# branch\\.${name} (.+)$`, "m").exec(porcelain)?.[1];
  const oid = field("oid");
  const head = field("head");
  const behind = /^\+\d+ -(\d+)$/.exec(field("ab") ?? "")?.[1];
  return {
    commit: oid && oid !== "(initial)" ? oid : null,
    branch: head && head !== "(detached)" ? head : null,
    subject: subject.trim() || null,
    // A token pasted into a clone URL must not reach the dashboard.
    remote: remote.trim().replace(/^(https?:\/\/)[^/@]*@/, "$1") || null,
    dirty: porcelain.split("\n").some((line) => line && !line.startsWith("#")),
    behind: behind === undefined ? null : Number(behind),
  };
}

/**
 * Git runs in the shell container, never on the host: a repository's own
 * config can name programs to run. It shares the shell's home, so one
 * `gh auth login` there covers cloning from the dashboard too.
 */
export class Git {
  private repositories: { at: number; value: VivadoRepositories } | null = null;

  constructor(
    private readonly containers: Containers,
    private readonly run: Exec,
  ) {}

  private async inShell(
    command: readonly string[],
    timeoutMs = 60_000,
  ): Promise<ExecResult> {
    await this.containers.ensureShell();
    return this.run(
      [
        "docker",
        "exec",
        "-e",
        "GIT_TERMINAL_PROMPT=0",
        "-e",
        "GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
        SHELL_CONTAINER,
        // Killing `docker exec` alone would leave the program running.
        "timeout",
        "-k",
        "5",
        String(Math.ceil(timeoutMs / 1_000)),
        ...command,
      ],
      { timeoutMs: timeoutMs + 10_000 },
    );
  }

  private async git(
    id: string,
    args: readonly string[],
    timeoutMs?: number,
  ): Promise<string> {
    const result = await this.inShell(
      ["git", "-C", `/work/${id}`, ...args],
      timeoutMs,
    );
    if (result.code !== 0) {
      throw new AgentError(422, "GIT_FAILED", gitError(result));
    }
    return result.stdout;
  }

  async clone(id: string, repository: string, ref?: string): Promise<void> {
    const result = await this.inShell(
      [
        "git",
        "clone",
        "--recurse-submodules",
        ...(ref ? ["--branch", ref] : []),
        "--",
        remoteUrl(repository),
        `/work/${id}`,
      ],
      CLONE_TIMEOUT_MS,
    );
    if (result.code !== 0) {
      throw new AgentError(422, "GIT_FAILED", gitError(result));
    }
  }

  async init(id: string): Promise<void> {
    const result = await this.inShell(["git", "init", "-q", `/work/${id}`]);
    if (result.code !== 0) {
      throw new AgentError(422, "GIT_FAILED", gitError(result));
    }
  }

  async status(id: string): Promise<VivadoGit | null> {
    const result = await this.inShell([
      "bash",
      "-c",
      [
        'cd "/work/$1" && [ -e .git ] || exit 0',
        "git status --porcelain=v2 --branch --untracked-files=normal && printf '\\036'",
        "{ git log -1 --format=%s 2>/dev/null || true; } && printf '\\036'",
        "{ git remote get-url origin 2>/dev/null || true; }",
      ].join("\n"),
      "status",
      id,
    ]);
    if (result.code !== 0) {
      throw new AgentError(422, "GIT_FAILED", gitError(result));
    }
    if (!result.stdout) return null;
    const [porcelain = "", subject = "", remote = ""] =
      result.stdout.split("\x1e");
    return parseStatus(porcelain, subject, remote);
  }

  async pull(id: string, ref?: string): Promise<void> {
    await this.git(
      id,
      ["fetch", "--prune", "--tags", "origin"],
      CLONE_TIMEOUT_MS,
    );
    if (ref) {
      await this.git(id, ["switch", ref]).catch(async () => {
        // Not a branch: a tag or commit, looked at in place.
        await this.git(id, ["switch", "--detach", ref]);
      });
    }
    const git = await this.status(id);
    if (git?.branch && git.behind !== null) {
      await this.git(id, ["merge", "--ff-only", "@{upstream}"]);
    }
    await this.git(
      id,
      ["submodule", "update", "--init", "--recursive"],
      CLONE_TIMEOUT_MS,
    );
  }

  async branches(id: string): Promise<{ branches: string[]; tags: string[] }> {
    const text = await this.git(id, [
      "for-each-ref",
      "--sort=-creatordate",
      "--format=%(refname)",
      "refs/heads",
      "refs/remotes/origin",
      "refs/tags",
    ]);
    const branches = new Set<string>();
    const tags: string[] = [];
    for (const name of text.split("\n")) {
      const branch = /^refs\/(?:heads|remotes\/origin)\/(.+)$/.exec(name)?.[1];
      if (branch && branch !== "HEAD") branches.add(branch);
      const tag = /^refs\/tags\/(.+)$/.exec(name)?.[1];
      if (tag) tags.push(tag);
    }
    return { branches: [...branches], tags };
  }

  /** What `gh` in the shell is signed in to. */
  async listRepositories(): Promise<VivadoRepositories> {
    const cached = this.repositories;
    if (cached && Date.now() - cached.at < REPOSITORIES_TTL_MS) {
      return cached.value;
    }
    const account = await this.inShell(["gh", "api", "user", "-q", ".login"]);
    if (account.code !== 0) return { account: null, repositories: [] };
    const listed = await this.inShell([
      "gh",
      "repo",
      "list",
      "--limit",
      "500",
      "--json",
      "nameWithOwner,description,isPrivate,pushedAt",
    ]);
    if (listed.code !== 0) {
      throw new AgentError(502, "GITHUB_FAILED", gitError(listed));
    }
    const value: VivadoRepositories = {
      account: account.stdout.trim(),
      repositories: repositoryListSchema
        .parse(JSON.parse(listed.stdout))
        .map((repository) => ({
          name: repository.nameWithOwner,
          description: repository.description || null,
          private: repository.isPrivate,
          pushedAt: repository.pushedAt,
        }))
        .sort((left, right) =>
          (right.pushedAt ?? "").localeCompare(left.pushedAt ?? ""),
        ),
    };
    this.repositories = { at: Date.now(), value };
    return value;
  }
}

function gitError(result: ExecResult): string {
  if (
    /could not read (Username|Password)|Permission denied \(publickey/.test(
      result.stderr,
    )
  ) {
    return "No such repository, or it is private: run gh auth login in a shell";
  }
  const lines = result.stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("Cloning into"));
  const fatal = lines.findLast((line) => /^(fatal|error):/.test(line));
  return (
    (fatal ?? lines.at(-1))
      ?.replace(/(https?:\/\/)[^/@\s]*@/g, "$1")
      .slice(0, 500) || `git exited ${result.code}`
  );
}
