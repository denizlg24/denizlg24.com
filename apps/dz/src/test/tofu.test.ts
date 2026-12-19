import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

import { groupFixture } from "./fixtures";
import { FakeApi, login, only, type RunOptions, Sandbox } from "./harness";
import { parseHcl, stringOf } from "./hcl-reader";

setDefaultTimeout(40_000);

/**
 * A stand-in for tofu/terraform: records each invocation (argv, cwd, the
 * DENIZ_* environment and the backend-config file as it is during the run)
 * as one JSON line, prints configured markers and exits with a configured
 * code. `bin/<name>` are /bin/sh wrappers so PATH lookups find a plain name.
 */
const FAKE_SOURCE = `
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = __DIR__;
const args = process.argv.slice(2);
const configPath = join(dir, "config.json");
const config = existsSync(configPath)
  ? JSON.parse(readFileSync(configPath, "utf8"))
  : {};
const flag = args.find((arg) => arg.startsWith("-backend-config="));
let backend = null;
if (flag !== undefined) {
  const path = flag.slice("-backend-config=".length);
  try {
    const stat = statSync(path);
    backend = { path, content: readFileSync(path, "utf8"), mode: stat.mode & 0o777 };
  } catch {
    backend = { path, content: null, mode: null };
  }
}
appendFileSync(
  join(dir, "log.jsonl"),
  JSON.stringify({
    as: process.env.FAKE_TOFU_AS ?? null,
    args,
    cwd: process.cwd(),
    env: {
      DENIZ_API_URL: process.env.DENIZ_API_URL ?? null,
      DENIZ_TOKEN: process.env.DENIZ_TOKEN ?? null,
    },
    backend,
  }) + "\\n",
);
const isInit = args[0] === "init";
process.stdout.write(isInit ? "INIT-STDOUT-MARKER\\n" : "CMD-STDOUT-MARKER\\n");
process.stderr.write(isInit ? "INIT-STDERR-MARKER\\n" : "CMD-STDERR-MARKER\\n");
process.exit(isInit ? (config.initExit ?? 0) : (config.exit ?? 0));
`;

const invocationSchema = z.object({
  as: z.string().nullable(),
  args: z.array(z.string()),
  cwd: z.string(),
  env: z.object({
    DENIZ_API_URL: z.string().nullable(),
    DENIZ_TOKEN: z.string().nullable(),
  }),
  backend: z
    .object({
      path: z.string(),
      content: z.string().nullable(),
      mode: z.number().nullable(),
    })
    .nullable(),
});
type Invocation = z.infer<typeof invocationSchema>;

const BACKEND_FLAG = /^-backend-config=(.+)$/;

let api: FakeApi;
let sandbox: Sandbox;
let fakeDir: string;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("shop"));
  sandbox = await Sandbox.create();
  fakeDir = join(sandbox.root, "fake");
  await mkdir(join(fakeDir, "bin"), { recursive: true });
  await Bun.write(
    join(fakeDir, "fake-tofu.mjs"),
    FAKE_SOURCE.replace("__DIR__", JSON.stringify(fakeDir)),
  );
});
afterEach(async () => {
  await sandbox.dispose();
});

/** Writes `bin/<name>` that runs the fake under that name; returns its path. */
async function installFake(name: string): Promise<string> {
  const path = join(fakeDir, "bin", name);
  await Bun.write(
    path,
    `#!/bin/sh\nFAKE_TOFU_AS=${name} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(fakeDir, "fake-tofu.mjs"))} "$@"\n`,
  );
  await chmod(path, 0o755);
  return path;
}

async function configure(config: {
  initExit?: number;
  exit?: number;
}): Promise<void> {
  await Bun.write(join(fakeDir, "config.json"), JSON.stringify(config));
}

async function invocations(): Promise<Invocation[]> {
  const file = Bun.file(join(fakeDir, "log.jsonl"));
  if (!(await file.exists())) return [];
  return (await file.text())
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => invocationSchema.parse(JSON.parse(line)));
}

async function runTofu(args: string[], options: RunOptions = {}) {
  const fake = await installFake("dz-tofu-fake");
  return await sandbox.run(api, args, {
    ...options,
    env: { DZ_TOFU: fake, ...(options.env ?? {}) },
  });
}

function backendPath(invocation: Invocation): string {
  const flags = invocation.args.filter((arg) => BACKEND_FLAG.test(arg));
  const flag = only(flags);
  return flag.replace(BACKEND_FLAG, "$1");
}

function headersIn(content: string): Record<string, string> {
  const headers = parseHcl(content).attributes.get("headers");
  if (headers?.kind !== "object") throw new Error("headers is not a map");
  return Object.fromEntries(
    [...headers.entries].map(([key, value]) => [key, stringOf(value)]),
  );
}

describe("dz tofu: the wrapped command", () => {
  test("runs a quiet init with the backend config, then the user's command verbatim", async () => {
    const result = await runTofu(["tofu", "plan", "-out=plan.bin"]);
    expect(result.exitCode).toBe(0);
    const [init, command, ...rest] = await invocations();
    expect(rest).toEqual([]);
    if (init === undefined || command === undefined) {
      throw new Error("expected an init and a command");
    }
    expect(init.args[0]).toBe("init");
    const path = backendPath(init);
    expect([...init.args].sort()).toEqual(
      [
        "init",
        "-input=false",
        "-reconfigure",
        `-backend-config=${path}`,
      ].sort(),
    );
    expect(command.args).toEqual(["plan", "-out=plan.bin"]);
  });

  test("dz tf is an alias of dz tofu", async () => {
    const result = await runTofu(["tf", "plan", "-out=plan.bin"]);
    expect(result.exitCode).toBe(0);
    const runs = await invocations();
    expect(runs.map((run) => run.args[0])).toEqual(["init", "plan"]);
    expect(runs[1]?.args).toEqual(["plan", "-out=plan.bin"]);
  });

  test("a leading -- is stripped and the rest passed on", async () => {
    const result = await runTofu(["tofu", "--", "plan", "-var", "x=1"]);
    expect(result.exitCode).toBe(0);
    expect((await invocations()).at(-1)?.args).toEqual(["plan", "-var", "x=1"]);
  });

  test("only the leading -- is stripped; a later one is passed on", async () => {
    const result = await runTofu(["tofu", "--", "console", "--", "x"]);
    expect(result.exitCode).toBe(0);
    expect((await invocations()).at(-1)?.args).toEqual(["console", "--", "x"]);
  });

  test("dz flags after tofu are not parsed but passed on verbatim", async () => {
    const args = [
      "plan",
      "--help",
      "-o",
      "json",
      "-g",
      "shop",
      "--format",
      "tf",
      "--confirm",
      "shop",
    ];
    const result = await runTofu(["tofu", ...args]);
    expect(result.exitCode).toBe(0);
    expect((await invocations()).at(-1)?.args).toEqual(args);
  });

  test("exits with the command's exit code", async () => {
    await configure({ exit: 7 });
    const result = await runTofu(["tofu", "apply"]);
    expect(result.exitCode).toBe(7);
  });

  test("passes exit code 2 through rather than treating it as usage", async () => {
    await configure({ exit: 2 });
    const result = await runTofu(["tofu", "plan", "-detailed-exitcode"]);
    expect(result.exitCode).toBe(2);
  });

  test("the command's stdout and stderr reach the terminal", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.stdout).toContain("CMD-STDOUT-MARKER");
    expect(result.stderr).toContain("CMD-STDERR-MARKER");
  });

  test("a successful init prints nothing", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const all = result.stdout + result.stderr;
    expect(all).not.toContain("INIT-STDOUT-MARKER");
    expect(all).not.toContain("INIT-STDERR-MARKER");
  });

  test("a failing init shows its output, skips the command and exits with init's code", async () => {
    await configure({ initExit: 3 });
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(3);
    const all = result.stdout + result.stderr;
    expect(all).toContain("INIT-STDOUT-MARKER");
    expect(all).toContain("INIT-STDERR-MARKER");
    expect((await invocations()).map((run) => run.args[0])).toEqual(["init"]);
  });

  test("runs init and the command in dz's current directory", async () => {
    const cwd = join(sandbox.root, "infra", "shop");
    await mkdir(cwd, { recursive: true });
    const result = await runTofu(["tofu", "plan"], { cwd });
    expect(result.exitCode).toBe(0);
    const runs = await invocations();
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(realpathSync(run.cwd)).toBe(realpathSync(cwd));
    }
  });
});

describe("dz tofu init", () => {
  test("runs a single init with the backend config and -reconfigure added", async () => {
    const result = await runTofu(["tofu", "init", "-upgrade"]);
    expect(result.exitCode).toBe(0);
    const init = only(await invocations());
    expect(init.args[0]).toBe("init");
    const path = backendPath(init);
    expect([...init.args].sort()).toEqual(
      ["init", "-upgrade", "-reconfigure", `-backend-config=${path}`].sort(),
    );
  });

  test("does not add a second -reconfigure", async () => {
    const result = await runTofu(["tofu", "init", "-reconfigure", "-upgrade"]);
    expect(result.exitCode).toBe(0);
    const init = only(await invocations());
    expect(init.args.filter((arg) => arg === "-reconfigure")).toHaveLength(1);
    expect(init.args).toContain("-upgrade");
    expect(init.args.filter((arg) => BACKEND_FLAG.test(arg))).toHaveLength(1);
  });

  test("dz tofu -- init is also a single init", async () => {
    const result = await runTofu(["tofu", "--", "init"]);
    expect(result.exitCode).toBe(0);
    const init = only(await invocations());
    expect(init.args[0]).toBe("init");
    expect(init.args.filter((arg) => BACKEND_FLAG.test(arg))).toHaveLength(1);
  });

  test("exits with init's exit code", async () => {
    await configure({ initExit: 5 });
    const result = await runTofu(["tofu", "init"]);
    expect(result.exitCode).toBe(5);
    expect(await invocations()).toHaveLength(1);
  });

  test("the backend config is 0600 during init and gone afterwards", async () => {
    const result = await runTofu(["tofu", "init"]);
    expect(result.exitCode).toBe(0);
    const init = only(await invocations());
    expect(init.backend?.mode).toBe(0o600);
    expect(existsSync(backendPath(init))).toBe(false);
  });
});

describe("dz tofu: credentials", () => {
  test("the backend config sends the access token as a bearer header", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const init = (await invocations())[0];
    const content = init?.backend?.content;
    if (typeof content !== "string") throw new Error("backend config unread");
    const token = api.issuedAccess.at(-1);
    if (token === undefined) throw new Error("no access token issued");
    expect(headersIn(content)).toEqual({ Authorization: `Bearer ${token}` });
    expect(api.validTokens.has(token)).toBe(true);
  });

  test("uses client_credentials when DZ_CLIENT_ID and DZ_CLIENT_SECRET are set", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    expect(api.grants("client_credentials").length).toBeGreaterThanOrEqual(1);
    const token = api.issuedAccess.at(-1);
    expect((await invocations())[1]?.env.DENIZ_TOKEN).toBe(token ?? "");
  });

  test("the backend config is mode 0600 while tofu runs", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    expect((await invocations())[0]?.backend?.mode).toBe(0o600);
  });

  test("the backend config is deleted after a successful run", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const init = (await invocations())[0];
    if (init === undefined) throw new Error("no init");
    expect(existsSync(backendPath(init))).toBe(false);
  });

  test("the backend config is deleted when the command fails", async () => {
    await configure({ exit: 1 });
    const result = await runTofu(["tofu", "apply"]);
    expect(result.exitCode).toBe(1);
    const init = (await invocations())[0];
    if (init === undefined) throw new Error("no init");
    expect(existsSync(backendPath(init))).toBe(false);
  });

  test("the backend config is deleted when init fails", async () => {
    await configure({ initExit: 4 });
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(4);
    const init = only(await invocations());
    expect(existsSync(backendPath(init))).toBe(false);
  });

  test("every tofu process gets DENIZ_API_URL and DENIZ_TOKEN", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const token = api.issuedAccess.at(-1);
    if (token === undefined) throw new Error("no access token issued");
    const runs = await invocations();
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      expect(run.env).toEqual({ DENIZ_API_URL: api.url, DENIZ_TOKEN: token });
    }
  });

  test("the environment token and the header token are the same", async () => {
    const result = await runTofu(["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const [init, command] = await invocations();
    const content = init?.backend?.content;
    if (typeof content !== "string") throw new Error("backend config unread");
    expect(headersIn(content).Authorization).toBe(
      `Bearer ${command?.env.DENIZ_TOKEN ?? "missing"}`,
    );
  });

  test("a stored session about to expire is refreshed and the fresh token used", async () => {
    api.sessionExpiresIn = 10;
    const signIn = await login(sandbox, api);
    expect(signIn.result.exitCode).toBe(0);
    api.sessionExpiresIn = 3600;
    const stale = api.issuedAccess.at(-1);
    api.tokenRequests = [];
    const result = await runTofu(["tofu", "plan"], { auth: "session" });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(1);
    const fresh = api.issuedAccess.at(-1);
    expect(fresh).not.toBe(stale);
    const command = (await invocations()).at(-1);
    expect(command?.env.DENIZ_TOKEN).toBe(fresh ?? "");
  });

  test("a stored session with time left is used as is", async () => {
    const signIn = await login(sandbox, api);
    expect(signIn.result.exitCode).toBe(0);
    const token = api.issuedAccess.at(-1);
    api.tokenRequests = [];
    const result = await runTofu(["tofu", "plan"], { auth: "session" });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(0);
    expect((await invocations()).at(-1)?.env.DENIZ_TOKEN).toBe(token ?? "");
  });

  test("signed out fails NOT_SIGNED_IN and never runs tofu", async () => {
    const result = await runTofu(["tofu", "plan"], { auth: "session" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("NOT_SIGNED_IN");
    expect(await invocations()).toEqual([]);
  });
});

describe("dz tofu: finding the binary", () => {
  async function runWithPath(
    names: string[],
    env: Record<string, string> = {},
  ) {
    for (const name of names) await installFake(name);
    return await sandbox.run(api, ["tofu", "version"], {
      env: { PATH: join(fakeDir, "bin"), ...env },
    });
  }

  test("$DZ_TOFU wins over tofu and terraform on PATH", async () => {
    const custom = await installFake("custom-tofu");
    const result = await runWithPath(["tofu", "terraform"], {
      DZ_TOFU: custom,
    });
    expect(result.exitCode).toBe(0);
    const runs = await invocations();
    expect(runs.length).toBeGreaterThan(0);
    expect(new Set(runs.map((run) => run.as))).toEqual(
      new Set(["custom-tofu"]),
    );
  });

  test("tofu on PATH is preferred over terraform", async () => {
    const result = await runWithPath(["tofu", "terraform"]);
    expect(result.exitCode).toBe(0);
    const runs = await invocations();
    expect(runs.length).toBeGreaterThan(0);
    expect(new Set(runs.map((run) => run.as))).toEqual(new Set(["tofu"]));
  });

  test("terraform on PATH is used when there is no tofu", async () => {
    const result = await runWithPath(["terraform"]);
    expect(result.exitCode).toBe(0);
    const runs = await invocations();
    expect(runs.length).toBeGreaterThan(0);
    expect(new Set(runs.map((run) => run.as))).toEqual(new Set(["terraform"]));
  });

  test("with neither, it fails TOFU_NOT_FOUND with exit code 1", async () => {
    const result = await runWithPath([]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("TOFU_NOT_FOUND");
    expect(await invocations()).toEqual([]);
  });
});
