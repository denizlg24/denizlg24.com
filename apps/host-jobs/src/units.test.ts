import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "./exec";
import { Units } from "./units";

const A = "a".repeat(32);
const B = "0123456789abcdef".repeat(2);
const LIMITS = { cpus: 3, memoryGb: 8, weight: 100 };
const UNIT = /^host-job@[0-9a-f]{32}\.service$/;

const base = realpathSync(mkdtempSync(join(tmpdir(), "host-jobs-units-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let jobsRoot: string;
let commands: string[][];
let answer: ExecResult;
/** What the job's folder held when each command ran. */
let onCommand: () => void;
let units: Units;

beforeEach(() => {
  const root = mkdtempSync(join(base, "case-"));
  jobsRoot = join(root, "jobs");
  for (const id of [A, B]) {
    mkdirSync(join(jobsRoot, id, "out"), { recursive: true });
  }
  commands = [];
  answer = { code: 0, stdout: "", stderr: "" };
  onCommand = () => {};
  const run: Exec = async (command) => {
    commands.push([...command]);
    onCommand();
    return answer;
  };
  units = new Units({
    jobsRoot,
    cgroupRoot: join(root, "cgroup"),
    slice: "hostjobs.slice",
    run,
  });
});

/** Starts a job and runs the file it wrote, as the unit does. */
async function runStart(cwd: string, command: string) {
  await units.start({ id: A, cwd, command, interactive: false }, LIMITS);
  const process = Bun.spawn(["bash", join(jobsRoot, A, "start")], {
    cwd: base,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
    process.exited,
  ]);
  return { stdout, stderr, code };
}

describe("start", () => {
  test.each([
    "plain",
    "with space",
    "it's",
    'say "hi"',
    "'; echo planted; '",
    "$HOME $(echo planted) `echo planted`",
    "back\\slash\\",
    "new\nline",
    "olá 漢字",
    "-P",
    "*",
  ])("runs the command in the directory %p", async (name) => {
    const cwd = join(base, "directories", name);
    mkdirSync(cwd, { recursive: true });
    const result = await runStart(cwd, "pwd -P; exit 7");
    expect(result).toMatchObject({ stdout: `${cwd}\n`, code: 7 });
  });

  test("runs the command as the Bash script it is", async () => {
    const result = await runStart(
      base,
      [
        "false",
        "total=0",
        "for n in 1 2 3; do",
        "  total=$((total + n))",
        "done",
        "cat <<'END'",
        `it's "$total" \\n`,
        "END",
        `[[ $total == 6 ]] && echo "total $total" # a comment`,
      ].join("\n"),
    );
    expect(result).toMatchObject({
      stdout: `it's "$total" \\n\ntotal 6\n`,
      code: 0,
    });
  });

  test("does not run the command when the directory is gone", async () => {
    const result = await runStart(join(base, "gone"), "echo ran");
    expect(result.stdout).toBe("");
    expect(result.code).not.toBe(0);
  });

  test("removes the end of an earlier run before it starts the unit", async () => {
    const ended = join(jobsRoot, A, "out", "ended");
    writeFileSync(ended, "success exited 0 0 1 1 no\n");
    const seen: boolean[] = [];
    onCommand = () => {
      if (commands.at(-1)?.includes("start")) seen.push(existsSync(ended));
    };
    await units.start(
      { id: A, cwd: base, command: "true", interactive: false },
      LIMITS,
    );
    expect(seen).toEqual([false]);
    expect(await units.end(A)).toBeNull();
  });

  test("sets the limits, then starts the unit, with its script written", async () => {
    const written: boolean[] = [];
    onCommand = () => void written.push(existsSync(join(jobsRoot, A, "start")));
    await units.start(
      { id: A, cwd: base, command: "true", interactive: false },
      LIMITS,
    );
    const limits = commands.findIndex((command) =>
      command.includes("set-property"),
    );
    const start = commands.findIndex((command) => command.includes("start"));
    expect(limits).toBeGreaterThanOrEqual(0);
    expect(start).toBeGreaterThan(limits);
    expect(written[start]).toBe(true);
  });

  test("fails when systemd refuses the unit", async () => {
    answer = { code: 1, stdout: "", stderr: "Access denied" };
    await expect(
      units.start(
        { id: A, cwd: base, command: "true", interactive: false },
        LIMITS,
      ),
    ).rejects.toThrow();
  });
});

describe("unit names", () => {
  test("every systemctl call names only units of jobs", async () => {
    await units.start(
      { id: A, cwd: base, command: "true", interactive: true },
      LIMITS,
    );
    await units.setLimits(A, LIMITS);
    await units.stop(A);
    for (const signal of ["SIGINT", "SIGSTOP", "SIGCONT"] as const) {
      await units.signal(A, signal);
    }
    await units.active([A, B]).catch(() => {});
    const systemctl = commands.filter((command) =>
      command.includes("systemctl"),
    );
    expect(systemctl.length).toBeGreaterThanOrEqual(7);
    for (const command of systemctl) {
      const named = command.filter((part) => /@|\.service|\.slice/.test(part));
      expect(named.length).toBeGreaterThan(0);
      for (const name of named) expect(name).toMatch(UNIT);
    }
  });

  const wrong = [
    "",
    "abc",
    "A".repeat(32),
    "a".repeat(31),
    "a".repeat(33),
    `${A}\n`,
    `${A} ssh.service`,
    "../../etc",
    "*",
  ];
  const actions: [string, (id: string) => Promise<unknown>][] = [
    [
      "start",
      (id) =>
        units.start(
          { id, cwd: base, command: "true", interactive: false },
          LIMITS,
        ),
    ],
    ["setLimits", (id) => units.setLimits(id, LIMITS)],
    ["stop", (id) => units.stop(id)],
    ["signal", (id) => units.signal(id, "SIGINT")],
    ["active", (id) => units.active([A, id])],
  ];

  test.each(actions)("%s refuses any other id", async (_, action) => {
    for (const id of wrong) {
      await expect((async () => action(id))()).rejects.toThrow();
    }
    expect(commands).toEqual([]);
  });
});

describe("end", () => {
  const write = (text: string) =>
    writeFileSync(join(jobsRoot, A, "out", "ended"), text);

  test("is null without the file", async () => {
    expect(await units.end(A)).toBeNull();
  });

  test.each([
    [
      "success exited 0 0 1500000 1048576 no\n",
      {
        result: "success",
        exitCode: 0,
        signal: null,
        outOfMemory: false,
        cpuSeconds: 1.5,
        memoryPeakBytes: 1_048_576,
        stopped: false,
      },
    ],
    [
      "exit-code exited 137 2 0 8589934592 no\n",
      {
        result: "exit-code",
        exitCode: 137,
        signal: null,
        outOfMemory: true,
        cpuSeconds: 0,
        memoryPeakBytes: 8_589_934_592,
        stopped: false,
      },
    ],
    [
      "signal killed TERM 0 250000 4096 yes\n",
      {
        result: "signal",
        exitCode: null,
        signal: "TERM",
        outOfMemory: false,
        cpuSeconds: 0.25,
        memoryPeakBytes: 4_096,
        stopped: true,
      },
    ],
    [
      "core-dump dumped SEGV 0 250000 4096 no\n",
      {
        result: "core-dump",
        exitCode: null,
        signal: "SEGV",
        outOfMemory: false,
        cpuSeconds: 0.25,
        memoryPeakBytes: 4_096,
        stopped: false,
      },
    ],
  ])("reads %p", async (text, expected) => {
    write(text);
    expect(await units.end(A)).toEqual(expected);
  });

  const GOOD = "success exited 0 0 1500000 1048576 no\n";
  const path = () => join(jobsRoot, A, "out", "ended");

  // The job can write there as well, so nothing in it may be trusted.
  test.each<[string, () => void]>([
    ["an empty file", () => write("")],
    ["six fields", () => write("success exited 0 0 1500000 1048576\n")],
    ["eight fields", () => write("success exited 0 0 1 1 no no\n")],
    ["another last word", () => write("success exited 0 0 1 1 maybe\n")],
    ["another verb", () => write("success left 0 0 1 1 no\n")],
    ["a status that is no number", () => write("success exited x 0 1 1 no\n")],
    ["a count that is no number", () => write("success exited 0 0 x 1 no\n")],
    ["a negative count", () => write("success exited 0 0 -1 1 no\n")],
    ["a second line", () => write(`${GOOD}${GOOD}`)],
    ["binary garbage", () => writeFileSync(path(), Uint8Array.of(0, 255, 10))],
    ["a directory", () => mkdirSync(path())],
    ["a link to /dev/zero", () => symlinkSync("/dev/zero", path())],
    ["a link to nothing", () => symlinkSync(join(base, "none"), path())],
    [
      "a link to a good file",
      () => {
        writeFileSync(join(base, "good"), GOOD);
        symlinkSync(join(base, "good"), path());
      },
    ],
    [
      "a good line in a huge file",
      () => {
        write(GOOD);
        truncateSync(path(), 8 * 1_024 ** 3);
      },
    ],
    [
      "a FIFO",
      () => void expect(Bun.spawnSync(["mkfifo", path()]).exitCode).toBe(0),
    ],
  ])(
    "believes nothing of %s, at once",
    async (_, make) => {
      make();
      const started = performance.now();
      const end = await units.end(A);
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(end).toMatchObject({
        exitCode: null,
        signal: null,
        stopped: false,
      });
    },
    3_000,
  );

  test("numbers of any length leave finite readings", async () => {
    write(`success exited 0 0 ${"9".repeat(400)} ${"9".repeat(400)} no\n`);
    const end = await units.end(A);
    expect(end?.cpuSeconds).toBeFinite();
    expect(end?.memoryPeakBytes).toBeFinite();
  });
});

describe("active", () => {
  const block = (id: string, state: string) =>
    `Id=host-job@${id}.service\nActiveState=${state}\n`;

  test.each([
    ["active", true],
    ["activating", true],
    ["deactivating", true],
    ["reloading", true],
    ["inactive", false],
    ["failed", false],
  ] as const)("%s counts as running: %p", async (state, running) => {
    answer = { code: 0, stdout: block(A, state), stderr: "" };
    expect((await units.active([A])).has(A)).toBe(running);
  });

  test("tells several units apart, in any order", async () => {
    answer = {
      code: 0,
      stdout: `${block(B, "active")}\n${block(A, "failed")}`,
      stderr: "",
    };
    expect([...(await units.active([A, B]))]).toEqual([B]);
  });

  test("no ids are no units", async () => {
    answer = { code: 0, stdout: "Id=\nActiveState=active\n", stderr: "" };
    expect((await units.active([])).size).toBe(0);
  });

  // Only `inactive` and `failed` mean ended; no answer is neither.
  test("does not take a systemctl that fails for ended units", async () => {
    answer = { code: 1, stdout: "", stderr: "Failed to connect to bus" };
    const seen = await units.active([A]).catch(() => "refused" as const);
    expect(seen === "refused" || seen.has(A)).toBe(true);
  });
});
