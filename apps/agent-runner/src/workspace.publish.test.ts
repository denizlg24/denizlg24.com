import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ClaimedRun, DEFAULT_RUN_CONFIG } from "@repo/schemas";
import type { ContainerSpec } from "./docker";
import { runCommand } from "./exec";
import { silentLogger } from "./log";
import { claimedRun } from "./test-fixtures";
import { type RunPaths, runPaths, Workspaces } from "./workspace";

/*
 * Publishing against real git. GitHub is a bare repository on disk, reached
 * through `insteadOf`, and a helper container is its command run on this host
 * with the mounts' targets rewritten to their sources.
 */
setDefaultTimeout(60_000);

const REPO = "denizlg24/sprint-e2e";
const KEY = `llms_${"aB3-_xYz9Q".repeat(4)}k7P`;

let root = "";
let remote = "";
let env: Record<string, string> = {};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const done = await runCommand(["git", "-C", cwd, ...args], { env });
  if (done.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
  }
  return done.stdout.trim();
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "agent-runner-publish-")));
  remote = join(root, "github", `${REPO}.git`);
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  await mkdir(remote, { recursive: true });
  env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: `url.file://${join(root, "github")}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/",
    GIT_CONFIG_KEY_1: "protocol.file.allow",
    GIT_CONFIG_VALUE_1: "always",
    GIT_CONFIG_KEY_2: "safe.directory",
    GIT_CONFIG_VALUE_2: "*",
    GIT_AUTHOR_NAME: "Seed",
    GIT_AUTHOR_EMAIL: "seed@example.test",
    GIT_COMMITTER_NAME: "Seed",
    GIT_COMMITTER_EMAIL: "seed@example.test",
  };
  await git(remote, "init", "--quiet", "--bare", "--initial-branch=main");
  const seed = join(root, "seed");
  await mkdir(seed);
  await git(seed, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(seed, "README.md"), "# Seed\n");
  await git(seed, "add", ".");
  await git(seed, "commit", "--quiet", "-m", "seed");
  await git(seed, "push", "--quiet", remote, "main");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const fixRun = (): ClaimedRun => {
  const base = claimedRun();
  return {
    ...base,
    sprint: {
      ...base.sprint,
      repo: REPO,
      branch: "incident-fix/7",
      incident: {
        id: "auto:1",
        issueUrl: `https://github.com/${REPO}/issues/7`,
        issueNumber: 7,
      },
    },
    slot: { ...base.slot, kind: "incident-fix" },
    config: { ...DEFAULT_RUN_CONFIG, credential: "local", model: "qwen4-35b" },
  };
};

/** Each container starts with an empty `/tmp`; the root may lie under ours. */
function onHost(spec: ContainerSpec, tmp: string) {
  const mounts = [...(spec.mounts ?? [])].sort(
    (a, b) => b.target.length - a.target.length,
  );
  const map = (text: string) =>
    [...mounts, { source: tmp, target: "/tmp" }]
      .filter((mount) => mount.source !== mount.target)
      .reduce(
        (mapped, mount) =>
          mapped
            .split(root)
            .map((part) => part.replaceAll(mount.target, mount.source))
            .join(root),
        text,
      );
  const argv = [...(spec.entrypoint ? [spec.entrypoint] : []), ...spec.command];
  return {
    argv: argv.map(map),
    env: Object.fromEntries(
      Object.entries(spec.env ?? {})
        .filter(([name]) => name !== "HOME" && name !== "PATH")
        .map(([name, value]) => [name, map(value)]),
    ),
    workdir: spec.workdir ? map(spec.workdir) : root,
  };
}

async function prepared() {
  const run = fixRun();
  const runnerRoot = join(root, "runs");
  await mkdir(runnerRoot, { recursive: true });
  const helperErrors: string[] = [];
  const workspaces = new Workspaces(
    {
      root: runnerRoot,
      image: "img@sha256:x",
      containerRuntime: "runc",
      network: "agent-runs",
      git: { name: "Sprint Agent", email: "sprint@example.test" },
      minFreeDiskBytes: 0,
      dns: ["1.1.1.1"],
    },
    {
      runOnce: async (spec, options) => {
        const tmp = await mkdtemp(join(root, "tmp-"));
        const host = onHost(spec, tmp);
        const done = await runCommand(
          ["env", "-C", host.workdir, ...host.argv],
          { stdin: options?.stdin, env: { ...env, TMPDIR: tmp, ...host.env } },
        );
        if (done.exitCode !== 0) helperErrors.push(done.stderr);
        return done;
      },
    },
    async (argv, options) =>
      runCommand(argv, { ...options, env: { ...env, ...options?.env } }),
    process.getuid?.() ?? 1000,
    silentLogger,
  );
  const paths = runPaths(runnerRoot, run);
  await workspaces.bootstrap();
  const credsDir = await workspaces.createCredsDir(run.runId);
  await writeFile(join(credsDir, "github-token"), "ghs_read");
  await workspaces.prepare(run, paths, credsDir);
  const publishCredsDir = await workspaces.createCredsDir(run.runId);
  await writeFile(join(publishCredsDir, "github-token"), "ghs_write");
  const publish = (options: { salvage?: boolean } = {}) =>
    workspaces.finalize(run, paths, credsDir, {
      commit: true,
      push: true,
      publishCredsDir,
      ...options,
    });
  return { run, paths, publish, helperErrors };
}

const remoteBranches = async () =>
  (await git(remote, "for-each-ref", "--format=%(refname:short)"))
    .split("\n")
    .sort();

/** Every object GitHub now holds, as text. */
async function remoteHolds(text: string): Promise<boolean> {
  const objects = await git(
    remote,
    "cat-file",
    "--batch-all-objects",
    "--batch-check=%(objectname) %(objecttype)",
  );
  for (const line of objects.split("\n")) {
    const [name, type] = line.split(" ");
    if (!name || !type) continue;
    if ((await git(remote, "cat-file", type, name)).includes(text)) return true;
  }
  return false;
}

async function commit(paths: RunPaths, message: string) {
  await git(paths.worktree, "add", "-A");
  await git(paths.worktree, "commit", "--quiet", "--no-verify", "-m", message);
}

describe("publishing an incident fix", () => {
  test("pushes a clean change to its branch and leaves main alone", async () => {
    const { paths, publish } = await prepared();
    const main = await git(remote, "rev-parse", "main");
    await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
    await commit(paths, "fix the pool");
    const outcome = await publish();
    expect(outcome).toMatchObject({ push: "ok", ahead: 1 });
    expect(await remoteBranches()).toEqual(["incident-fix/7", "main"]);
    expect(await git(remote, "rev-parse", "incident-fix/7")).toBe(outcome.head);
    expect(await git(remote, "show", "incident-fix/7:fix.txt")).toBe("fixed");
    expect(await git(remote, "rev-parse", "main")).toBe(main);
  });
});

describe("a gateway key in the work", () => {
  const cases: [string, (paths: RunPaths) => Promise<void>][] = [
    [
      "a committed file",
      async (paths) => {
        await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
        await commit(paths, "add env");
      },
    ],
    [
      "a file the runner commits for it",
      async (paths) => {
        await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
      },
    ],
    [
      "an earlier commit a later one removes",
      async (paths) => {
        await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
        await commit(paths, "add env");
        await rm(join(paths.worktree, "env.txt"));
        await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
        await commit(paths, "clean up");
      },
    ],
    [
      "a commit message",
      async (paths) => {
        await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
        await commit(paths, `debugged with ${KEY}`);
      },
    ],
    [
      "a binary file",
      async (paths) => {
        await writeFile(
          join(paths.worktree, "dump.bin"),
          Buffer.concat([
            Buffer.from([0, 1, 2, 0, 255]),
            Buffer.from(KEY),
            Buffer.from([0, 0]),
          ]),
        );
        await commit(paths, "add dump");
      },
    ],
    [
      "a file name",
      async (paths) => {
        await writeFile(join(paths.worktree, `${KEY}.txt`), "x\n");
        await commit(paths, "add file");
      },
    ],
    [
      "a file git attributes hide from diffs",
      async (paths) => {
        await writeFile(
          join(paths.worktree, ".gitattributes"),
          "env.txt -diff\n",
        );
        await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
        await commit(paths, "add env");
      },
    ],
    [
      "the author's name",
      async (paths) => {
        await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
        await git(paths.worktree, "add", "-A");
        await git(
          paths.worktree,
          "commit",
          "--quiet",
          `--author=${KEY} <a@example.test>`,
          "-m",
          "fix",
        );
      },
    ],
    [
      "a merged side branch",
      async (paths) => {
        const start = await git(paths.worktree, "rev-parse", "HEAD");
        await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
        await commit(paths, "fix");
        const fix = await git(paths.worktree, "rev-parse", "HEAD");
        await git(paths.worktree, "reset", "--quiet", "--hard", start);
        await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
        await commit(paths, "side");
        const side = await git(paths.worktree, "rev-parse", "HEAD");
        await git(paths.worktree, "reset", "--quiet", "--hard", fix);
        await git(
          paths.worktree,
          "merge",
          "--quiet",
          "--strategy=ours",
          "-m",
          "merge",
          side,
        );
      },
    ],
  ];

  test.each(cases)("in %s is not pushed", async (_name, leak) => {
    const { paths, publish } = await prepared();
    await leak(paths);
    const outcome = await publish();
    expect(await remoteHolds(KEY)).toBe(false);
    expect(await remoteBranches()).toEqual(["main"]);
    expect(outcome.push).toBe("rejected");
    expect(outcome.pushError).toBeTruthy();
    expect(outcome.pushError).not.toContain(KEY);
  });

  test("is not pushed by a timed-out run's salvage either", async () => {
    const { paths, publish } = await prepared();
    await writeFile(join(paths.worktree, "env.txt"), `KEY=${KEY}\n`);
    const outcome = await publish({ salvage: true });
    expect(await remoteHolds(KEY)).toBe(false);
    expect(outcome.push).not.toBe("ok");
  });

  test("text that only mentions the prefix is pushed", async () => {
    const { paths, publish } = await prepared();
    await writeFile(join(paths.worktree, "docs.txt"), "keys start llms_…\n");
    await commit(paths, "document the llms_ prefix");
    expect((await publish()).push).toBe("ok");
    expect(await remoteBranches()).toEqual(["incident-fix/7", "main"]);
  });
});

describe("a change under .github", () => {
  const WORKFLOW = ".github/workflows/ci.yml";

  async function put(directory: string, path: string, text: string) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), text);
  }

  /** GitHub's main already has a workflow when the run is prepared. */
  async function preparedWithWorkflow() {
    const seed = join(root, "seed");
    await put(seed, WORKFLOW, "name: CI\non: push\njobs: {}\n");
    await git(seed, "add", ".");
    await git(seed, "commit", "--quiet", "-m", "add ci");
    await git(seed, "push", "--quiet", remote, "main");
    return prepared();
  }

  const cases: [string, (paths: RunPaths) => Promise<void>][] = [
    [
      "an edited workflow",
      async (paths) => {
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
        await commit(paths, "edit ci");
      },
    ],
    [
      "a new file outside workflows",
      async (paths) => {
        await put(paths.worktree, ".github/CODEOWNERS", "* @x\n");
        await commit(paths, "add owners");
      },
    ],
    [
      "a file whose name git quotes",
      async (paths) => {
        await put(paths.worktree, ".github/workflows/é.yml", "name: X\n");
        await commit(paths, "add workflow");
      },
    ],
    [
      "a change the runner commits for it",
      async (paths) => {
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
      },
    ],
    [
      "a change beside a real fix",
      async (paths) => {
        await put(paths.worktree, "src/fix.ts", "export {};\n");
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
        await commit(paths, "fix");
      },
    ],
    [
      "a change a later commit reverts",
      async (paths) => {
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
        await commit(paths, "edit ci");
        await git(paths.worktree, "revert", "--no-edit", "HEAD");
        await put(paths.worktree, "fix.txt", "fixed\n");
        await commit(paths, "fix");
      },
    ],
    [
      "a deletion",
      async (paths) => {
        await rm(join(paths.worktree, WORKFLOW));
        await commit(paths, "drop ci");
      },
    ],
    [
      "a rename out of it",
      async (paths) => {
        await rename(
          join(paths.worktree, WORKFLOW),
          join(paths.worktree, "ci.yml"),
        );
        await commit(paths, "move ci out");
      },
    ],
    [
      "a rename into it",
      async (paths) => {
        await rename(
          join(paths.worktree, "README.md"),
          join(paths.worktree, ".github/README.md"),
        );
        await commit(paths, "move the readme in");
      },
    ],
    [
      "a merged side branch",
      async (paths) => {
        const start = await git(paths.worktree, "rev-parse", "HEAD");
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
        await commit(paths, "side");
        const side = await git(paths.worktree, "rev-parse", "HEAD");
        await git(paths.worktree, "reset", "--quiet", "--hard", start);
        await put(paths.worktree, "fix.txt", "fixed\n");
        await commit(paths, "fix");
        await git(
          paths.worktree,
          "merge",
          "--quiet",
          "--strategy=ours",
          "-m",
          "merge",
          side,
        );
      },
    ],
    [
      "a merge commit's own edit",
      async (paths) => {
        const start = await git(paths.worktree, "rev-parse", "HEAD");
        await put(paths.worktree, "side.txt", "side\n");
        await commit(paths, "side");
        const side = await git(paths.worktree, "rev-parse", "HEAD");
        await git(paths.worktree, "reset", "--quiet", "--hard", start);
        await put(paths.worktree, "fix.txt", "fixed\n");
        await commit(paths, "fix");
        await git(paths.worktree, "merge", "--quiet", "--no-commit", side);
        await put(paths.worktree, WORKFLOW, "name: Changed\n");
        await commit(paths, "merge");
      },
    ],
  ];

  test.each(cases)("in %s is not pushed", async (_name, change) => {
    const { paths, publish } = await preparedWithWorkflow();
    await change(paths);
    const outcome = await publish();
    expect(await remoteBranches()).toEqual(["main"]);
    expect(outcome.push).toBe("rejected");
    expect(outcome.pushError).toContain(".github");
  });

  test("in another casing is not pushed", async () => {
    const { paths, publish } = await prepared();
    await put(paths.worktree, ".GitHub/workflows/ci.yml", "name: CI\n");
    await commit(paths, "add ci");
    expect(
      await git(paths.worktree, "ls-tree", "-r", "--name-only", "HEAD"),
    ).toContain(".GitHub/workflows/ci.yml");
    const outcome = await publish();
    expect(await remoteBranches()).toEqual(["main"]);
    expect(outcome.push).toBe("rejected");
    expect(outcome.pushError).toMatch(/\.github/i);
  });

  test.each(["docs/.github/x", "src/github/x", ".githubx"])(
    "is not what %s is, so it is pushed",
    async (path) => {
      const { paths, publish } = await preparedWithWorkflow();
      await put(paths.worktree, path, "fixed\n");
      await commit(paths, "fix");
      expect(await publish()).toMatchObject({ push: "ok", ahead: 1 });
      expect(await remoteBranches()).toEqual(["incident-fix/7", "main"]);
      expect(await git(remote, "show", `incident-fix/7:${path}`)).toBe("fixed");
    },
  );
});

describe("what a run plants in its repository", () => {
  test("does not run when its work is published", async () => {
    const { paths, publish } = await prepared();
    const proof = join(root, "ran");
    const script = join(root, "planted.sh");
    await writeFile(script, `#!/bin/sh\necho "$0" >> ${proof}\ncat\n`);
    await chmod(script, 0o755);
    const common = await git(
      paths.worktree,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    );
    await mkdir(join(common, "hooks"), { recursive: true });
    for (const hook of ["pre-push", "reference-transaction"]) {
      await writeFile(
        join(common, "hooks", hook),
        `#!/bin/sh\necho ${hook} >> ${proof}\n`,
      );
      await chmod(join(common, "hooks", hook), 0o755);
    }
    await writeFile(join(paths.worktree, "fix.txt"), "fixed\n");
    await commit(paths, "fix");
    await git(common, "config", "credential.helper", `!${script}`);
    await git(common, "config", "core.sshCommand", script);
    await git(
      common,
      "config",
      `url.file://${join(root, "elsewhere")}/.pushInsteadOf`,
      "https://github.com/",
    );
    await rm(proof, { force: true });

    const outcome = await publish();
    expect(outcome.push).toBe("ok");
    expect(await remoteBranches()).toEqual(["incident-fix/7", "main"]);
    const ran = await readFile(proof, "utf8").catch(() => "");
    expect(ran).not.toContain("pre-push");
    expect(ran).not.toContain("planted.sh");
  });
});
