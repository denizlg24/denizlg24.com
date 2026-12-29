import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import type { VivadoFile } from "@repo/schemas/cloud";
import { AgentError } from "./errors";

/** Tool droppings: never sources, never copied into a job. */
const GENERATED_DIRECTORY =
  /^(\.git|\.Xil|\.svn|node_modules|xsim\.dir|.*\.(cache|runs|sim|hw|ip_user_files))$/;

function errno(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined;
}

export function isMissing(error: unknown): boolean {
  const code = errno(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * The real path of `relative` inside `root`. Projects and jobs are written by
 * code from repositories, so a symlink in one must not read the host.
 */
export async function resolveInside(
  root: string,
  relative: string,
): Promise<string> {
  const base = await realpath(root);
  let target: string;
  try {
    target = await realpath(join(base, relative));
  } catch (error) {
    if (isMissing(error))
      throw new AgentError(404, "NOT_FOUND", "No such file");
    throw error;
  }
  if (target !== base && !target.startsWith(base + sep)) {
    throw new AgentError(404, "NOT_FOUND", "No such file");
  }
  return target;
}

/** Where a new file may be written: its nearest existing parent is inside `root`. */
export async function resolveForWrite(
  root: string,
  relative: string,
): Promise<string> {
  const base = await realpath(root);
  const target = join(base, relative);
  if (!target.startsWith(base + sep)) {
    throw new AgentError(400, "INVALID_PATH", "Use a path inside the project");
  }
  let parent = dirname(target);
  while (true) {
    try {
      const real = await realpath(parent);
      if (real !== base && !real.startsWith(base + sep)) {
        throw new AgentError(
          400,
          "INVALID_PATH",
          "Use a path inside the project",
        );
      }
      break;
    } catch (error) {
      if (!isMissing(error)) throw error;
      parent = dirname(parent);
    }
  }
  const existing = await lstat(target).catch(() => null);
  if (existing && !existing.isFile()) {
    throw new AgentError(409, "NOT_A_FILE", "Not a regular file");
  }
  await mkdir(dirname(target), { recursive: true });
  return target;
}

export async function walk(
  root: string,
  options: { limit: number; includeGenerated?: boolean },
): Promise<{ files: VivadoFile[]; truncated: boolean }> {
  const files: VivadoFile[] = [];
  const queue = [""];
  while (queue.length > 0) {
    const directory = queue.shift() ?? "";
    const entries = await readdir(join(root, directory), {
      withFileTypes: true,
    }).catch(() => []);
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = directory ? `${directory}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (
          entry.name === ".Xil" ||
          (!options.includeGenerated && GENERATED_DIRECTORY.test(entry.name))
        ) {
          continue;
        }
        queue.push(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= options.limit) return { files, truncated: true };
      const stat = await lstat(join(root, path)).catch(() => null);
      if (!stat) continue;
      files.push({
        path,
        bytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
  }
  return { files, truncated: false };
}

const GENERATED_FILE = /(^|\/)(results|[^/]+\.gen)\//;

/** Globs in order; a tool's own output counts only when a pattern names it. */
export function matchGlobs(
  paths: readonly string[],
  patterns: readonly string[],
): string[] {
  const globs = patterns.map((pattern) => ({
    glob: new Bun.Glob(pattern),
    generated: GENERATED_FILE.test(pattern),
  }));
  return paths.filter((path) =>
    globs.some(
      ({ glob, generated }) =>
        glob.match(path) && (generated || !GENERATED_FILE.test(path)),
    ),
  );
}

export async function readTextIfSmall(
  path: string,
  maxBytes: number,
): Promise<string | null> {
  // A running job can swap a file for a pipe, which would block the open.
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
  );
  try {
    const found = await handle.stat();
    if (!found.isFile() || found.size > maxBytes) return null;
    return (await handle.readFile()).toString("utf8");
  } finally {
    await handle.close();
  }
}

export async function writeAtomic(path: string, content: string) {
  const temporary = `${path}.${crypto.randomUUID()}.new`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
