#!/usr/bin/env bun
/**
 * Picks the OpenTofu workspaces (`apps/<app>/infra` and `infra-<suffix>`) a
 * change can affect.
 *
 *   bun scripts/ci/terraform-select.ts [--base <sha>] [--workspace <name>]
 *
 * Prints `any=<bool>` and `matrix=<json>` for $GITHUB_OUTPUT, then `any_dev` and
 * `dev_matrix` for the selected ones with an `infra/dev` configuration. Without `--base`,
 * or with a diff that cannot be trusted, every workspace is selected.
 */
import { posix } from "node:path";
import { parseArgs } from "node:util";
import { Glob } from "bun";
import { changedFiles, isDocumentation } from "./gate";
import { scopedSchemaImporters } from "./terraform-imports";
import { lockfilePackages } from "./terraform-lockfile";

const LOCKFILE = "bun.lock";
const MANIFEST = "workspace.json";
const MANIFEST_KEYS = ["workspace", "paths", "migrates", "dev", "promotable"];
/** The dev environment's own configuration, inside the workspace's directory. */
const DEV_DIRECTORY = "dev";
const WORKSPACE_NAME = /^[a-z][a-z0-9-]{1,62}$/;
/** Root files every app's build reads. */
const ROOT_INPUTS = [
  "package.json",
  "turbo.json",
  "bunfig.toml",
  ".npmrc",
  ".dockerignore",
  "patches/**",
];

/** Every tracked path to its text; only manifests are ever read. */
export type RepoTree = ReadonlyMap<string, string>;

export interface TerraformWorkspace {
  name: string;
  appDirectory: string;
  directory: string;
  paths: string[];
  migrates: string | null;
  /** Set when every merge deploys the app's dev environment. */
  dev?: true;
  /** Set when production runs the image dev built instead of another build. */
  promotable?: true;
}

export interface WorkspacePackage {
  name: string;
  directory: string;
  dependencies: string[];
}

export interface WorkspaceSelection {
  workspaces: TerraformWorkspace[];
  reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function readJson(tree: RepoTree, path: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(tree.get(path) ?? "");
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object`);
  return value;
}

function parseManifest(tree: RepoTree, directory: string): TerraformWorkspace {
  const path = `${directory}/${MANIFEST}`;
  const manifest = readJson(tree, path);
  const unknownKey = Object.keys(manifest).find(
    (key) => !MANIFEST_KEYS.includes(key),
  );
  if (unknownKey) throw new Error(`${path} has an unknown key "${unknownKey}"`);
  const { workspace, paths = [], migrates = null, dev, promotable } = manifest;
  if (typeof workspace !== "string" || !WORKSPACE_NAME.test(workspace)) {
    throw new Error(`${path} needs "workspace": the Forge site name`);
  }
  if (!isStringArray(paths)) {
    throw new Error(`${path}: "paths" is a list of globs`);
  }
  if (migrates !== null && typeof migrates !== "string") {
    throw new Error(`${path}: "migrates" is a string`);
  }
  if (dev !== undefined && dev !== true) {
    throw new Error(`${path}: "dev" is true or absent`);
  }
  if (promotable !== undefined && (promotable !== true || dev !== true)) {
    throw new Error(`${path}: "promotable" is true, beside "dev": true`);
  }
  const devPrefix = `${directory}/${DEV_DIRECTORY}/`;
  const configured = [...tree.keys()].some(
    (file) =>
      posix.dirname(file) === `${directory}/${DEV_DIRECTORY}` &&
      file.endsWith(".tf"),
  );
  if (configured !== (dev === true)) {
    throw new Error(
      `${path}: "dev": true and *.tf files in ${devPrefix} go together`,
    );
  }
  return {
    name: workspace,
    appDirectory: posix.dirname(directory),
    directory,
    paths,
    migrates,
    ...(dev ? { dev } : {}),
    ...(promotable ? { promotable } : {}),
  };
}

export function discoverWorkspaces(tree: RepoTree): TerraformWorkspace[] {
  const configured = new Set<string>();
  const manifests = new Set<string>();
  for (const path of tree.keys()) {
    const match = /^(apps\/[^/]+\/infra(?:-[a-z0-9-]+)?)\/([^/]+)$/.exec(path);
    const [, directory, file] = match ?? [];
    if (!directory || !file) continue;
    if (file.endsWith(".tf")) configured.add(directory);
    if (file === MANIFEST) manifests.add(directory);
  }
  for (const directory of configured) {
    if (!manifests.has(directory)) {
      throw new Error(`${directory} has Terraform files but no ${MANIFEST}`);
    }
  }
  const workspaces = [...manifests].sort().map((directory) => {
    if (!configured.has(directory)) {
      throw new Error(`${directory} has a ${MANIFEST} but no *.tf files`);
    }
    return parseManifest(tree, directory);
  });
  const names = new Set<string>();
  for (const { name, directory } of workspaces) {
    if (names.has(name)) {
      throw new Error(`${directory}: workspace "${name}" is declared twice`);
    }
    names.add(name);
  }
  return workspaces;
}

/** The packages the root manifest's `workspaces` globs name. */
export function discoverPackages(tree: RepoTree): WorkspacePackage[] {
  const { workspaces } = readJson(tree, "package.json");
  if (!isStringArray(workspaces)) {
    throw new Error("package.json needs a list of workspaces");
  }
  const globs = workspaces.map((pattern) => new Glob(pattern));
  return [...tree.keys()].flatMap((path) => {
    if (!path.endsWith("/package.json")) return [];
    const directory = posix.dirname(path);
    if (!globs.some((glob) => glob.match(directory))) return [];
    const manifest = readJson(tree, path);
    const { name } = manifest;
    if (typeof name !== "string") throw new Error(`${path} has no name`);
    const dependencies = [
      manifest.dependencies,
      manifest.devDependencies,
      manifest.optionalDependencies,
      manifest.peerDependencies,
    ].flatMap((field) =>
      isRecord(field)
        ? Object.entries(field).flatMap(([dependency, version]) =>
            typeof version === "string" && version.startsWith("workspace:")
              ? [dependency]
              : [],
          )
        : [],
    );
    return [{ name, directory, dependencies }];
  });
}

/** The app's own packages and everything they depend on through the workspace. */
export function dependencyClosure(
  appDirectory: string,
  packages: WorkspacePackage[],
): WorkspacePackage[] {
  const byName = new Map(packages.map((entry) => [entry.name, entry]));
  const pending = packages.filter(
    ({ directory }) =>
      directory === appDirectory || directory.startsWith(`${appDirectory}/`),
  );
  const found = new Map<string, WorkspacePackage>();
  for (let next = pending.pop(); next; next = pending.pop()) {
    if (found.has(next.name)) continue;
    found.set(next.name, next);
    for (const name of next.dependencies) {
      const dependency = byName.get(name);
      if (!dependency) {
        throw new Error(`${next.name} depends on missing workspace ${name}`);
      }
      pending.push(dependency);
    }
  }
  return [...found.values()];
}

const matches = (path: string, pattern: string) =>
  new Glob(pattern).match(path);

const rootInput = (changed: readonly string[]) =>
  changed.find((path) => ROOT_INPUTS.some((pattern) => matches(path, pattern)));

/**
 * `lockfileAffected` contains packages whose resolved dependencies changed, or
 * null when dependency hashes could not be compared.
 */
export function selectWorkspaces(
  workspaces: TerraformWorkspace[],
  packages: WorkspacePackage[],
  changed: string[],
  lockfileAffected: ReadonlySet<string> | null,
  scopedInputs: ReadonlyMap<string, string[]> = new Map(),
): WorkspaceSelection {
  const sharedInput = rootInput(changed);
  if (sharedInput) return { workspaces, reason: `${sharedInput} changed` };
  const lockfileChanged = changed.includes(LOCKFILE);

  const selected = workspaces.filter((workspace) => {
    const closure = dependencyClosure(workspace.appDirectory, packages);
    const directories = [
      workspace.appDirectory,
      ...closure.map((entry) => entry.directory),
    ];
    return (
      changed.some(
        (path) =>
          workspace.paths.some((pattern) => matches(path, pattern)) ||
          (!isDocumentation(path) &&
            (scopedInputs.get(path) ?? [path]).some((file) =>
              directories.some((directory) => file.startsWith(`${directory}/`)),
            )),
      ) ||
      (lockfileChanged &&
        closure.some(
          ({ name }) => lockfileAffected === null || lockfileAffected.has(name),
        ))
    );
  });
  return {
    workspaces: selected,
    reason:
      lockfileChanged && lockfileAffected === null
        ? "path analysis with an unresolved lockfile diff"
        : "path and lockfile analysis",
  };
}

function matrix(workspaces: TerraformWorkspace[]): string {
  return JSON.stringify({
    include: workspaces.map(
      ({ name, directory, migrates, dev, promotable }) => ({
        workspace: name,
        directory,
        migrates: migrates ?? "",
        ...(dev ? { dev } : {}),
        ...(promotable ? { promotable } : {}),
      }),
    ),
  });
}

export function format(selection: WorkspaceSelection): string[] {
  return [
    `any=${selection.workspaces.length > 0}`,
    `matrix=${matrix(selection.workspaces)}`,
  ];
}

export function formatDev(selection: WorkspaceSelection): string[] {
  const workspaces = selection.workspaces.filter(({ dev }) => dev);
  return [
    `any_dev=${workspaces.length > 0}`,
    `dev_matrix=${matrix(workspaces)}`,
  ];
}

export async function readTree(): Promise<RepoTree> {
  const proc = Bun.spawn(["git", "ls-files", "-z"], {
    stdout: "pipe",
    stderr: "inherit",
  });
  const listing = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0) throw new Error("git ls-files failed");
  return new Map(
    await Promise.all(
      listing
        .split("\0")
        .filter(Boolean)
        .map(async (path): Promise<[string, string]> => {
          const manifest =
            /(^|\/)package\.json$/.test(path) || path.endsWith(`/${MANIFEST}`);
          return [path, manifest ? await Bun.file(path).text() : ""];
        }),
    ),
  );
}

async function main() {
  const { values } = parseArgs({
    options: { base: { type: "string" }, workspace: { type: "string" } },
  });
  const tree = await readTree();
  const workspaces = discoverWorkspaces(tree);
  const packages = discoverPackages(tree);

  let selection: WorkspaceSelection;
  if (values.workspace !== undefined) {
    const named = workspaces.filter(({ name }) => name === values.workspace);
    if (named.length === 0) {
      throw new Error(
        `No workspace "${values.workspace}". Known: ${workspaces.map(({ name }) => name).join(", ") || "none"}`,
      );
    }
    selection = { workspaces: named, reason: "named" };
  } else {
    const changed = values.base ? await changedFiles(values.base) : null;
    if (!changed) {
      selection = { workspaces, reason: "no reliable diff" };
    } else if (rootInput(changed)) {
      selection = selectWorkspaces(workspaces, packages, changed, null);
    } else {
      const [affected, scopedInputs] = await Promise.all([
        workspaces.length > 0 && changed.includes(LOCKFILE)
          ? lockfilePackages(
              values.base ?? "",
              packages.map(({ name }) => name),
            )
          : new Set<string>(),
        scopedSchemaImporters(changed),
      ]);
      selection = selectWorkspaces(
        workspaces,
        packages,
        changed,
        affected,
        scopedInputs,
      );
    }
  }
  console.error(
    `terraform: ${selection.workspaces.map(({ name }) => name).join(", ") || "none"} (${selection.reason})`,
  );
  for (const line of [...format(selection), ...formatDev(selection)]) {
    console.log(line);
  }
}

if (import.meta.main) await main();
