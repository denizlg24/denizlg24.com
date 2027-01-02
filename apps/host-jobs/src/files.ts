import { constants, existsSync } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import {
  HOST_JOB_MAX_UPLOAD_BYTES,
  type HostDirectory,
  type HostFileEntry,
  type HostTextFile,
} from "@repo/schemas/cloud";
import { AgentError } from "./errors";

const MAX_ENTRIES = 2_000;
const TEXT_BYTES = 512 * 1024;

function errno(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : undefined;
}

export function isMissing(error: unknown): boolean {
  const code = errno(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

function refusal(error: unknown): unknown {
  const code = errno(error);
  if (isMissing(error) || code === "ELOOP") {
    return new AgentError(404, "NOT_FOUND", "No such file");
  }
  if (code === "EACCES" || code === "EPERM") {
    return new AgentError(409, "NOT_PERMITTED", "The job keeps it to itself");
  }
  return error;
}

const inside = (root: string, path: string) =>
  path === root || path.startsWith(root + sep);

/** The real path of `relative`: jobs can plant a symlink to anywhere. */
export async function resolveInside(
  root: string,
  relative: string,
): Promise<string> {
  const base = await realpath(root);
  let target: string;
  try {
    target = await realpath(join(base, relative));
  } catch (error) {
    throw refusal(error);
  }
  if (!inside(base, target)) {
    throw new AgentError(404, "NOT_FOUND", "No such file");
  }
  return target;
}

/** What was opened, in case a job swapped a directory for a link meanwhile. */
async function assertInside(handle: FileHandle, root: string): Promise<void> {
  const link = `/proc/self/fd/${handle.fd}`;
  if (!existsSync("/proc/self/fd")) return;
  if (!inside(await realpath(root), await readlink(link))) {
    throw new AgentError(404, "NOT_FOUND", "No such file");
  }
}

/**
 * Runs `action` with a path to the directory that stays the same directory,
 * whatever a job puts at its name meanwhile.
 */
async function withDirectory<T>(
  root: string,
  target: string,
  action: (path: string) => Promise<T>,
): Promise<T> {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = constants;
  let handle: FileHandle;
  try {
    handle = await open(target, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  } catch (error) {
    throw refusal(error);
  }
  try {
    await assertInside(handle, root);
    const pinned = `/proc/self/fd/${handle.fd}`;
    return await action(existsSync(pinned) ? pinned : target);
  } finally {
    await handle.close();
  }
}

/** A regular file inside `root`. The caller closes it. */
export async function openInside(
  root: string,
  relative: string,
): Promise<FileHandle> {
  const target = await resolveInside(root, relative);
  let handle: FileHandle;
  try {
    // A job can swap the file for a pipe, which would block the open.
    handle = await open(
      target,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
  } catch (error) {
    throw refusal(error);
  }
  try {
    await assertInside(handle, root);
    if (!(await handle.stat()).isFile()) {
      throw new AgentError(404, "NOT_FOUND", "Not a file");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function listDirectory(
  root: string,
  relative: string,
): Promise<HostDirectory> {
  const target = await resolveInside(root, relative);
  return withDirectory(root, target, async (directory) => {
    const found = await readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        throw refusal(error);
      },
    );
    const rank = (entry: (typeof found)[number]) =>
      entry.isDirectory() ? 0 : 1;
    found.sort(
      (left, right) =>
        rank(left) - rank(right) || left.name.localeCompare(right.name),
    );
    const entries: HostFileEntry[] = [];
    for (const entry of found.slice(0, MAX_ENTRIES)) {
      const stat = await lstat(join(directory, entry.name)).catch(() => null);
      if (!stat) continue;
      entries.push({
        name: entry.name,
        kind: stat.isFile()
          ? "file"
          : stat.isDirectory()
            ? "directory"
            : stat.isSymbolicLink()
              ? "link"
              : "other",
        bytes: stat.isFile() ? stat.size : null,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
    return { path: relative, entries, truncated: found.length > MAX_ENTRIES };
  });
}

export async function readText(
  root: string,
  relative: string,
): Promise<HostTextFile> {
  const handle = await openInside(root, relative);
  try {
    const { size, mtime } = await handle.stat();
    const start = Math.max(0, size - TEXT_BYTES);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) {
      throw new AgentError(415, "NOT_TEXT", "Not a text file");
    }
    if (start > 0) bytes = bytes.subarray(bytes.indexOf(10) + 1);
    return {
      path: relative,
      data: bytes.toString("utf8"),
      bytes: size,
      modifiedAt: mtime.toISOString(),
      truncated: start > 0,
    };
  } finally {
    await handle.close();
  }
}

/** The directory `relative`, made where it is missing. */
async function makeInside(root: string, relative: string): Promise<string> {
  const base = await realpath(root);
  let parent = base;
  // Link by link, so that none of the new directories lands outside.
  for (const part of relative.split("/")) {
    if (part === "." || part === "") continue;
    parent = await withDirectory(root, parent, async (directory) => {
      const next = join(directory, part);
      await mkdir(next, { mode: 0o770 }).catch((error: unknown) => {
        if (errno(error) !== "EEXIST") throw refusal(error);
      });
      return realpath(next).catch((error: unknown) => {
        throw refusal(error);
      });
    });
    if (!inside(base, parent)) {
      throw new AgentError(400, "INVALID_PATH", "Use a path in the workspace");
    }
  }
  return parent;
}

/** Replaces or creates a file, whole or not at all. */
export async function writeInside(
  root: string,
  relative: string,
  content: ReadableStream<Uint8Array> | null,
): Promise<void> {
  const name = relative.split("/").at(-1) ?? "";
  if (!name || name === ".") {
    throw new AgentError(400, "INVALID_PATH", "Name a file");
  }
  const parent = await makeInside(root, dirname(relative));
  await withDirectory(root, parent, async (directory) => {
    const target = join(directory, name);
    const existing = await lstat(target).catch(() => null);
    if (existing && !existing.isFile()) {
      throw new AgentError(409, "NOT_A_FILE", "Not a regular file");
    }
    const temporary = join(directory, `.${crypto.randomUUID()}.upload`);
    try {
      const handle = await open(temporary, "wx", 0o660);
      try {
        let written = 0;
        for await (const chunk of content ?? []) {
          written += chunk.byteLength;
          if (written > HOST_JOB_MAX_UPLOAD_BYTES) {
            throw new AgentError(413, "TOO_LARGE", "At most 100 MB");
          }
          await handle.writeFile(chunk);
        }
        if (existing) await handle.chmod((existing.mode & 0o777) | 0o660);
      } finally {
        await handle.close();
      }
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw refusal(error);
    }
  });
}

export async function removeInside(
  root: string,
  relative: string,
): Promise<void> {
  const parent = await resolveInside(root, dirname(relative));
  await withDirectory(root, parent, async (directory) => {
    const target = join(directory, relative.split("/").at(-1) ?? "");
    try {
      if ((await lstat(target)).isDirectory()) {
        throw new AgentError(409, "NOT_A_FILE", "Not a file");
      }
      await rm(target);
    } catch (error) {
      throw refusal(error);
    }
  });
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
