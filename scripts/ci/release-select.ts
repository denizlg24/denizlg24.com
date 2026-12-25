#!/usr/bin/env bun
/**
 * Decides whether a push needs a host release, so a lockfile or Stream schema
 * change that cannot reach the released apps does not rebuild and redeploy them.
 *
 *   bun scripts/ci/release-select.ts <workflow> [--base <sha>]
 *
 * `<workflow>` is a file name in `.github/workflows` without its extension; its
 * `on.push.paths` is the only list of release inputs. Prints `any=<bool>` for
 * $GITHUB_OUTPUT. Without `--base`, or with a diff that cannot be trusted, the
 * release goes ahead.
 */
import { parseArgs } from "node:util";
import { Glob, YAML } from "bun";
import { changedFiles, isDocumentation } from "./gate";
import { scopedSchemaImporters } from "./terraform-imports";
import { lockfilePackages } from "./terraform-lockfile";
import {
  dependencyClosure,
  discoverPackages,
  readTree,
  type WorkspacePackage,
} from "./terraform-select";

const LOCKFILE = "bun.lock";

export interface ReleaseDecision {
  release: boolean;
  reason: string;
}

export function releasePaths(workflow: string): string[] {
  const parsed = YAML.parse(workflow) as {
    on?: { push?: { paths?: string[] } };
  } | null;
  const paths = parsed?.on?.push?.paths;
  if (!paths?.length) throw new Error("The workflow has no on.push.paths");
  return paths;
}

/** Documentation next to code never ships; under infra/ it can. */
const isIgnored = (path: string) =>
  isDocumentation(path) && /^(apps|packages)\//.test(path);

/**
 * `lockfileAffected` contains packages whose resolved dependencies changed, or
 * null when dependency hashes could not be compared.
 */
export function selectRelease(
  paths: readonly string[],
  packages: WorkspacePackage[],
  changed: readonly string[],
  lockfileAffected: ReadonlySet<string> | null,
  scopedInputs: ReadonlyMap<string, string[]> = new Map(),
): ReleaseDecision {
  const globs = paths
    .filter((pattern) => pattern !== LOCKFILE)
    .map((pattern) => new Glob(pattern));
  const input = changed.find(
    (path) =>
      !isIgnored(path) &&
      (scopedInputs.get(path) ?? [path]).some((file) =>
        globs.some((glob) => glob.match(file)),
      ),
  );
  if (input) return { release: true, reason: `${input} changed` };

  if (paths.includes(LOCKFILE) && changed.includes(LOCKFILE)) {
    if (lockfileAffected === null) {
      return { release: true, reason: "unresolved lockfile diff" };
    }
    const moved = paths
      .flatMap((pattern) => /^(apps\/[^/]+)\/\*\*$/.exec(pattern)?.[1] ?? [])
      .flatMap((directory) => dependencyClosure(directory, packages))
      .find(({ name }) => lockfileAffected.has(name));
    if (moved) {
      return { release: true, reason: `${moved.name} dependencies changed` };
    }
  }
  return { release: false, reason: "no release input changed" };
}

async function decide(
  workflow: string,
  base: string | undefined,
): Promise<ReleaseDecision> {
  const paths = releasePaths(
    await Bun.file(`.github/workflows/${workflow}.yml`).text(),
  );
  if (!base) return { release: true, reason: "not a push" };
  const changed = await changedFiles(base);
  if (!changed) return { release: true, reason: "no reliable diff" };
  const packages = discoverPackages(await readTree());
  const [affected, scopedInputs] = await Promise.all([
    changed.includes(LOCKFILE)
      ? lockfilePackages(
          base,
          packages.map(({ name }) => name),
        )
      : new Set<string>(),
    scopedSchemaImporters(changed),
  ]);
  return selectRelease(paths, packages, changed, affected, scopedInputs);
}

async function main() {
  const { values, positionals } = parseArgs({
    options: { base: { type: "string" } },
    allowPositionals: true,
  });
  const [workflow] = positionals;
  if (!workflow) throw new Error("Name the release workflow");
  const { release, reason } = await decide(workflow, values.base);
  console.error(`${workflow}: ${release ? "release" : "skip"} (${reason})`);
  console.log(`any=${release}`);
}

if (import.meta.main) await main();
