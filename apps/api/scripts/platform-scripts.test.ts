import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { z } from "zod";

const SCRIPTS = [
  "platform-backfill.ts",
  "platform-vault-import.ts",
  "platform-parity.ts",
] as const;

function run(script: string, args: string[]) {
  return Bun.spawnSync({
    cmd: [process.execPath, resolve(import.meta.dir, script), ...args],
    cwd: resolve(import.meta.dir, ".."),
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
}

const eventSchema = z.object({ event: z.string(), dryRun: z.boolean() });

function startEvent(
  result: ReturnType<typeof run>,
): z.infer<typeof eventSchema> | null {
  const output = `${result.stdout.toString()}\n${result.stderr.toString()}`;
  for (const line of output.split("\n")) {
    if (!line.startsWith("{")) continue;
    const parsed = eventSchema.safeParse(JSON.parse(line));
    if (parsed.success && parsed.data.event === "start") return parsed.data;
  }
  return null;
}

describe("platform scripts", () => {
  for (const script of SCRIPTS) {
    test(`${script} refuses --dry-run together with --execute`, () => {
      const result = run(script, ["--dry-run", "--execute"]);
      expect(result.exitCode).not.toBe(0);
    });

    test(`${script} is a dry run when no mode flag is given`, () => {
      const result = run(script, []);
      expect(startEvent(result)?.dryRun).toBe(true);
    });
  }

  test("platform-backfill.ts --classify alone is still a dry run", () => {
    const result = run("platform-backfill.ts", ["--classify"]);
    expect(startEvent(result)?.dryRun).toBe(true);
  });

  test("platform-backfill.ts --classify with both mode flags is refused", () => {
    const result = run("platform-backfill.ts", [
      "--classify",
      "--dry-run",
      "--execute",
    ]);
    expect(result.exitCode).not.toBe(0);
  });
});
