import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, turboVersion } from "./gate";

interface DependencyHashes {
  root: string;
  packages: Map<string, string>;
}

export function readDependencyHashes(stdout: string): DependencyHashes | null {
  try {
    const { globalCacheInputs, tasks } = JSON.parse(stdout);
    const root = globalCacheInputs?.hashOfExternalDependencies;
    if (typeof root !== "string" || !Array.isArray(tasks) || !tasks.length) {
      return null;
    }
    const packages = new Map<string, string>();
    for (const task of tasks) {
      const { package: name, hashOfExternalDependencies: hash } = task;
      if (typeof name !== "string" || typeof hash !== "string") return null;
      if (packages.has(name) && packages.get(name) !== hash) return null;
      packages.set(name, hash);
    }
    return { root, packages };
  } catch {
    return null;
  }
}

export function changedDependencies(
  before: DependencyHashes | null,
  after: DependencyHashes | null,
  packages: readonly string[],
): Set<string> | null {
  if (!before || !after || before.root !== after.root) return null;
  return new Set(
    packages.filter((name) => {
      const from = before.packages.get(name);
      const to = after.packages.get(name);
      return from === undefined || to === undefined || from !== to;
    }),
  );
}

/** Compare resolved dependency hashes independently of source changes. */
export async function lockfilePackages(
  base: string,
  packages: readonly string[],
): Promise<Set<string> | null> {
  const version = await turboVersion();
  if (!version) return null;
  const command = ["bunx", `turbo@${version}`, "run", "build", "--dry=json"];
  const env = { TURBO_TELEMETRY_DISABLED: "1" };
  const directory = await mkdtemp(join(tmpdir(), "terraform-lockfile-"));
  const checkout = join(directory, "base");
  let checkoutAdded = false;
  try {
    checkoutAdded = (
      await run([
        "git",
        "worktree",
        "add",
        "--quiet",
        "--detach",
        checkout,
        base,
      ])
    ).ok;
    if (!checkoutAdded) return null;
    const [before, after] = await Promise.all([
      run(command, env, checkout),
      run(command, env),
    ]);
    if (!before.ok || !after.ok) return null;
    return changedDependencies(
      readDependencyHashes(before.stdout),
      readDependencyHashes(after.stdout),
      packages,
    );
  } finally {
    if (checkoutAdded)
      await run(["git", "worktree", "remove", "--force", checkout]);
    await rm(directory, { recursive: true, force: true });
  }
}
