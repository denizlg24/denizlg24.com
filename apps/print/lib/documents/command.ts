import "server-only";

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/**
 * Runs a converter over a family member's file. It gets none of this process's
 * environment, which holds the database and sign-in secrets.
 */
export async function run(
  command: string,
  args: readonly string[],
  { home, timeoutMs = 60_000 }: { home: string; timeoutMs?: number },
): Promise<string> {
  const { stdout } = await execute(command, args, {
    cwd: home,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: home,
      LANG: "C.UTF-8",
    },
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

export async function withWorkspace<T>(
  work: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "print-"));
  try {
    return await work(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Converters are heavy, so only this many run at once; the rest wait. */
export function limiter(width: number) {
  let free = width;
  const waiting: (() => void)[] = [];
  return async function limited<T>(work: () => Promise<T>): Promise<T> {
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
