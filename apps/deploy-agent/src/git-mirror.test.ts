import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, statSync } from "node:fs";
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { spawnExec } from "./exec";
import { withTempDir } from "./fixtures";
import { GitMirror, type MirrorCheckoutInput } from "./git-mirror";

/**
 * Real git against a local bare repository standing in for GitHub. Nothing is
 * faked: the mirror's correctness is a property of what git leaves on disk.
 */

const BASE_DATE = Date.parse("2026-01-01T00:00:00Z") / 1000;

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      ...env,
    },
  });
  return {
    ok: result.exitCode === 0,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString(),
  };
}

function gitOk(cwd: string, args: string[], env?: Record<string, string>) {
  const result = git(cwd, args, env);
  if (!result.ok) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

interface Origin {
  bare: string;
  url: string;
  /** Oldest first; commit `i` has `app.txt` = `version ${i}`. */
  shas: string[];
}

async function makeOrigin(root: string, commits: number): Promise<Origin> {
  const work = join(root, "origin-work");
  const bare = join(root, "origin.git");
  await mkdir(work, { recursive: true });
  gitOk(work, ["init", "-q", "-b", "main"]);
  const shas: string[] = [];
  for (let i = 0; i < commits; i += 1) {
    await writeFile(join(work, "app.txt"), `version ${i}\n`);
    await writeFile(join(work, `file-${i}.txt`), `only in ${i}\n`);
    gitOk(work, ["add", "-A"]);
    const date = `${BASE_DATE + i * 86_400} +0000`;
    gitOk(work, ["commit", "-q", "-m", `commit ${i}`], {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    });
    shas.push(gitOk(work, ["rev-parse", "HEAD"]));
  }
  gitOk(root, ["clone", "-q", "--bare", work, bare]);
  return { bare, url: `file://${bare}`, shas };
}

function checkoutInput(
  origin: Origin,
  sha: string,
  destination: string,
): MirrorCheckoutInput {
  return {
    owner: "denizlg24",
    name: "app",
    sha,
    ref: "refs/heads/main",
    cloneUrl: origin.url,
    destination,
    signal: new AbortController().signal,
  };
}

async function versionIn(workspace: string): Promise<string> {
  return (await readFile(join(workspace, "app.txt"), "utf8")).trim();
}

/** Every bare repository under the mirror root, found by its shape on disk. */
function bareRepositories(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    const entries = readdirSync(dir);
    if (
      entries.includes("HEAD") &&
      entries.includes("objects") &&
      entries.includes("refs") &&
      !entries.includes(".git")
    ) {
      found.push(dir);
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
    }
  };
  walk(root);
  return found;
}

function onlyMirror(root: string): string {
  const repositories = bareRepositories(root);
  expect(repositories).toHaveLength(1);
  return repositories[0] ?? "";
}

function forgeRefs(mirror: string): string[] {
  const out = gitOk(mirror, [
    "for-each-ref",
    "--format=%(objectname)",
    "refs/forge/",
  ]);
  return out === "" ? [] : out.split("\n").sort();
}

async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(path)));
    else out.push(path);
  }
  return out;
}

describe("GitMirror.checkout", () => {
  it("checks out different commits concurrently, each in its own correct tree", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 3);
      const mirror = new GitMirror({
        root: join(dir, "mirrors"),
        exec: spawnExec,
      });
      const workspaces = origin.shas.map((_, i) => join(dir, `ws-${i}`));

      const leases = await Promise.all(
        origin.shas.map((sha, i) =>
          mirror.checkout(checkoutInput(origin, sha, workspaces[i] ?? "")),
        ),
      );

      for (const [i, workspace] of workspaces.entries()) {
        expect(await versionIn(workspace)).toBe(`version ${i}`);
        expect(gitOk(workspace, ["rev-parse", "HEAD"])).toBe(
          origin.shas[i] ?? "",
        );
        expect(gitOk(workspace, ["status", "--porcelain"])).toBe("");
        // A later commit's file must not leak into an earlier tree.
        expect(existsSync(join(workspace, `file-${i + 1}.txt`))).toBe(false);
      }
      for (const release of leases) release();
    });
  });

  it("checks out the same commit concurrently into independent trees", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 2);
      const sha = origin.shas[1] ?? "";
      const mirror = new GitMirror({
        root: join(dir, "mirrors"),
        exec: spawnExec,
      });
      const a = join(dir, "ws-a");
      const b = join(dir, "ws-b");

      const leases = await Promise.all([
        mirror.checkout(checkoutInput(origin, sha, a)),
        mirror.checkout(checkoutInput(origin, sha, b)),
      ]);

      for (const workspace of [a, b]) {
        expect(await versionIn(workspace)).toBe("version 1");
        expect(gitOk(workspace, ["rev-parse", "HEAD"])).toBe(sha);
      }
      expect((await stat(join(a, ".git"))).isDirectory()).toBe(true);
      expect((await stat(join(b, ".git"))).isDirectory()).toBe(true);
      for (const release of leases) release();
    });
  });

  it("does not need the remote again for a commit it already holds", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 2);
      const sha = origin.shas[0] ?? "";
      const mirror = new GitMirror({
        root: join(dir, "mirrors"),
        exec: spawnExec,
      });
      const first = await mirror.checkout(
        checkoutInput(origin, sha, join(dir, "ws-1")),
      );

      // The remote is gone: only a fetch could fail now.
      await rename(origin.bare, `${origin.bare}.gone`);
      const second = await mirror.checkout(
        checkoutInput(origin, sha, join(dir, "ws-2")),
      );

      expect(await versionIn(join(dir, "ws-2"))).toBe("version 0");
      expect(gitOk(join(dir, "ws-2"), ["rev-parse", "HEAD"])).toBe(sha);
      first();
      second();
    });
  });

  it("keeps a workspace's writes out of other workspaces and out of the mirror", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 2);
      const sha = origin.shas[1] ?? "";
      const mirror = new GitMirror({
        root: join(dir, "mirrors"),
        exec: spawnExec,
      });
      const a = join(dir, "ws-a");
      const b = join(dir, "ws-b");
      const leaseA = await mirror.checkout(checkoutInput(origin, sha, a));
      const leaseB = await mirror.checkout(checkoutInput(origin, sha, b));

      await writeFile(join(a, "app.txt"), "edited by the build\n");
      await writeFile(join(a, "generated.txt"), "build output\n");
      gitOk(a, ["add", "-A"]);
      gitOk(a, ["commit", "-q", "-m", "written inside a build"]);
      const buildCommit = gitOk(a, ["rev-parse", "HEAD"]);

      expect(await versionIn(b)).toBe("version 1");
      expect(existsSync(join(b, "generated.txt"))).toBe(false);
      expect(gitOk(b, ["status", "--porcelain"])).toBe("");
      expect(git(b, ["cat-file", "-e", buildCommit]).ok).toBe(false);

      const c = join(dir, "ws-c");
      const leaseC = await mirror.checkout(checkoutInput(origin, sha, c));
      expect(await versionIn(c)).toBe("version 1");
      expect(git(c, ["cat-file", "-e", buildCommit]).ok).toBe(false);
      expect(
        git(onlyMirror(join(dir, "mirrors")), ["cat-file", "-e", buildCommit])
          .ok,
      ).toBe(false);

      leaseA();
      leaseB();
      leaseC();
    });
  });

  it("is not blocked by lock files and temporary packs a killed process left", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 3);
      const root = join(dir, "mirrors");
      const first = new GitMirror({ root, exec: spawnExec });
      (
        await first.checkout(
          checkoutInput(origin, origin.shas[0] ?? "", join(dir, "ws-0")),
        )
      )();

      const bare = onlyMirror(root);
      await writeFile(join(bare, "shallow.lock"), "");
      await writeFile(join(bare, "config.lock"), "");
      await writeFile(join(bare, "packed-refs.lock"), "");
      await mkdir(join(bare, "refs", "forge"), { recursive: true });
      await writeFile(
        join(bare, "refs", "forge", `${origin.shas[2]}.lock`),
        "",
      );
      await mkdir(join(bare, "objects", "pack"), { recursive: true });
      await writeFile(
        join(bare, "objects", "pack", "tmp_pack_Ab12Cd"),
        "half a pack",
      );

      // A fresh process, as after an agent restart, fetching a new commit.
      const restarted = new GitMirror({ root, exec: spawnExec });
      const lease = await restarted.checkout(
        checkoutInput(origin, origin.shas[2] ?? "", join(dir, "ws-2")),
      );

      expect(await versionIn(join(dir, "ws-2"))).toBe("version 2");
      expect(gitOk(join(dir, "ws-2"), ["rev-parse", "HEAD"])).toBe(
        origin.shas[2] ?? "",
      );
      lease();
    });
  });

  it("rebuilds a mirror whose object store is corrupt", async () => {
    await withTempDir(async (dir) => {
      const origin = await makeOrigin(dir, 2);
      const root = join(dir, "mirrors");
      const first = new GitMirror({ root, exec: spawnExec });
      (
        await first.checkout(
          checkoutInput(origin, origin.shas[1] ?? "", join(dir, "ws-before")),
        )
      )();

      const bare = onlyMirror(root);
      for (const file of await filesUnder(join(bare, "objects"))) {
        if (file.endsWith(".pack") || /objects\/[0-9a-f]{2}\//.test(file)) {
          // Git writes objects read-only.
          await chmod(file, 0o644);
          await writeFile(file, "not a git object");
        }
      }

      const restarted = new GitMirror({ root, exec: spawnExec });
      const lease = await restarted.checkout(
        checkoutInput(origin, origin.shas[1] ?? "", join(dir, "ws-after")),
      );

      expect(await versionIn(join(dir, "ws-after"))).toBe("version 1");
      expect(gitOk(join(dir, "ws-after"), ["rev-parse", "HEAD"])).toBe(
        origin.shas[1] ?? "",
      );
      expect(
        git(join(dir, "ws-after"), ["fsck", "--connectivity-only"]).ok,
      ).toBe(true);
      lease();
    });
  });
});

describe("GitMirror.prune", () => {
  async function fetchAll(dir: string, keepShas: number) {
    const origin = await makeOrigin(dir, 4);
    const root = join(dir, "mirrors");
    const mirror = new GitMirror({ root, exec: spawnExec, keepShas });
    const leases: (() => void)[] = [];
    const workspaces: string[] = [];
    // One at a time, oldest commit first, so "newest" means the same thing
    // whether it is read as fetch order or commit date.
    for (const [i, sha] of origin.shas.entries()) {
      const workspace = join(dir, `ws-${i}`);
      leases.push(await mirror.checkout(checkoutInput(origin, sha, workspace)));
      workspaces.push(workspace);
      await Bun.sleep(15);
    }
    return { origin, root, mirror, leases, workspaces };
  }

  it("skips a repository with a checkout still leased", async () => {
    await withTempDir(async (dir) => {
      const { root, mirror, leases } = await fetchAll(dir, 2);
      const bare = onlyMirror(root);
      for (const release of leases.slice(1)) release();

      const report = await mirror.prune();

      expect(report.skippedBusy).toHaveLength(1);
      expect(report.removedShas).toBe(0);
      expect(forgeRefs(bare)).toHaveLength(4);
      leases[0]?.();
    });
  });

  it("keeps the newest keepShas commits once every lease is released", async () => {
    await withTempDir(async (dir) => {
      const { origin, root, mirror, leases } = await fetchAll(dir, 2);
      const bare = onlyMirror(root);
      for (const release of leases) release();

      const report = await mirror.prune();

      expect(report.skippedBusy).toEqual([]);
      expect(report.failures).toEqual([]);
      expect(report.removedShas).toBe(2);
      expect(forgeRefs(bare)).toEqual(
        [origin.shas[2] ?? "", origin.shas[3] ?? ""].sort(),
      );
    });
  });

  it("leaves workspaces of the kept commits valid", async () => {
    await withTempDir(async (dir) => {
      const { root, mirror, leases, workspaces } = await fetchAll(dir, 2);
      for (const release of leases) release();

      await mirror.prune();

      for (const [i, workspace] of workspaces.entries()) {
        if (i < 2) continue;
        expect(await versionIn(workspace)).toBe(`version ${i}`);
        expect(git(workspace, ["fsck", "--connectivity-only"]).ok).toBe(true);
        expect(git(workspace, ["log", "-1", "--format=%s"]).stdout).toBe(
          `commit ${i}`,
        );
      }
      expect(bareRepositories(root)).toHaveLength(1);
    });
  });

  it("serves a kept commit from the pruned mirror without the remote", async () => {
    await withTempDir(async (dir) => {
      const { origin, mirror, leases } = await fetchAll(dir, 2);
      for (const release of leases) release();
      await mirror.prune();

      await rename(origin.bare, `${origin.bare}.gone`);
      const lease = await mirror.checkout(
        checkoutInput(origin, origin.shas[3] ?? "", join(dir, "ws-again")),
      );

      expect(await versionIn(join(dir, "ws-again"))).toBe("version 3");
      lease();
    });
  });
});
