import { describe, expect, test } from "bun:test";
import { exec } from "./exec";

const MB = 1024 * 1024;

describe("exec", () => {
  test("gives a command's output, errors and exit code", async () => {
    expect(
      await exec(["sh", "-c", "printf 'olá\\n'; printf 'oops' >&2; exit 3"]),
    ).toEqual({ code: 3, stdout: "olá\n", stderr: "oops" });
  });

  test("gives a command its input", async () => {
    const result = await exec(["cat"], { stdin: "module top;\n" });
    expect(result).toMatchObject({ code: 0, stdout: "module top;\n" });
  });

  test("a few megabytes come whole", async () => {
    const result = await exec([
      "sh",
      "-c",
      `head -c ${4 * MB} /dev/zero | tr '\\0' a`,
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout.length).toBe(4 * MB);
    expect(/^a+$/.test(result.stdout)).toBe(true);
  });

  test.each([
    ["output", "exec yes"],
    ["errors", "exec yes >&2"],
  ])(
    "a command that prints %s without end is killed",
    async (_name, script) => {
      const result = await Promise.race([
        exec(["sh", "-c", script]),
        Bun.sleep(15_000).then(() => {
          throw new Error("still running");
        }),
      ]);
      expect(result.code).not.toBe(0);
      expect(result.stdout.length + result.stderr.length).toBeLessThan(40 * MB);
    },
    20_000,
  );
});
