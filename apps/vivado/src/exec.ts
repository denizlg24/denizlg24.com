export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  timeoutMs?: number;
  stdin?: string;
}

export type Exec = (
  command: readonly string[],
  options?: ExecOptions,
) => Promise<ExecResult>;

/** A repository's git config can print without end. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

export const exec: Exec = async (command, options = {}) => {
  const child = Bun.spawn([...command], {
    stdin: options.stdin === undefined ? "ignore" : Buffer.from(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
  });
  const read = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for await (const chunk of stream) {
      bytes += chunk.byteLength;
      if (bytes > MAX_OUTPUT_BYTES) {
        child.kill("SIGKILL");
        break;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  };
  const [stdout, stderr, code] = await Promise.all([
    read(child.stdout),
    read(child.stderr),
    child.exited,
  ]);
  return { code, stdout, stderr };
};

export async function execOk(
  run: Exec,
  command: readonly string[],
  options?: ExecOptions,
): Promise<string> {
  const result = await run(command, options);
  if (result.code !== 0) {
    const reason = result.stderr.trim() || result.stdout.trim();
    throw new Error(
      `${command[0]} ${command[1] ?? ""}: ${reason.slice(-1_000) || `exit ${result.code}`}`,
    );
  }
  return result.stdout;
}
