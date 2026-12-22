import { createInterface } from "node:readline/promises";
import { CliError, UsageError } from "./errors";

export function interactive(): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY);
}

export async function readLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

export async function readStdin(): Promise<string> {
  return await Bun.stdin.text();
}

/** Reads a line without echoing it; only valid on a TTY. */
export async function readHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return await new Promise<string>((resolve, reject) => {
    let value = "";
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          done();
          resolve(value);
          return;
        }
        if (char === "\u0003") {
          done();
          reject(new CliError("ABORTED", "Aborted"));
          return;
        }
        if (char === "\u007f") value = value.slice(0, -1);
        else value += char;
      }
    };
    const done = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
    };
    stdin.on("data", onData);
  });
}

/**
 * Destructive commands name what they destroy: `--confirm <name>` must equal
 * it, or on a terminal the name is typed back. Returns the confirmed name, the
 * same value the API takes as `?confirm=`.
 */
export async function confirmDestructive(
  name: string,
  flag: string | undefined,
  what: string,
): Promise<string> {
  if (flag !== undefined) {
    if (flag !== name) {
      throw new UsageError(`--confirm "${flag}" does not match "${name}"`);
    }
    return name;
  }
  if (!interactive()) {
    throw new UsageError(`${what} needs --confirm ${name}`);
  }
  const typed = await readLine(`${what}. Type ${name} to confirm: `);
  if (typed !== name) throw new CliError("ABORTED", "Aborted");
  return name;
}
