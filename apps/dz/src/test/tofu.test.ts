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
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  httpBackend,
  OVERRIDE_FILE,
  platformBackend,
  TofuSandbox,
} from "./fake-tofu";
import type { Invocation } from "./fake-tofu-protocol";
import { groupFixture } from "./fixtures";
import {
  CI_CLIENT_SECRET,
  type DzResult,
  FakeApi,
  login,
  only,
  TokenCommand,
} from "./harness";
import { parseHcl, plain } from "./hcl-reader";

setDefaultTimeout(40_000);

const PROXY_URL = /^http:\/\/127\.0\.0\.1:\d+$/;
const TF_HTTP = [
  "TF_HTTP_ADDRESS",
  "TF_HTTP_LOCK_ADDRESS",
  "TF_HTTP_UNLOCK_ADDRESS",
  "TF_HTTP_USERNAME",
  "TF_HTTP_PASSWORD",
];

let api: FakeApi;
let tofu: TofuSandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("shop"));
  tofu = await TofuSandbox.create();
});
afterEach(async () => {
  await tofu.dispose();
});

async function initAndCommand(): Promise<[Invocation, Invocation]> {
  const [init, command, ...rest] = await tofu.invocations();
  expect(rest).toEqual([]);
  if (init === undefined || command === undefined) {
    throw new Error("expected an init and a command");
  }
  expect([init.isInit, command.isInit]).toEqual([true, false]);
  return [init, command];
}

function overrideIn(run: Invocation): string {
  const content = run.files[OVERRIDE_FILE];
  if (content === undefined) throw new Error("no override during the run");
  return content;
}

function backendSettings(hcl: string): Record<string, unknown> {
  const terraform = only(parseHcl(hcl).blocks);
  expect(terraform.type).toBe("terraform");
  const backend = only(terraform.body.blocks);
  expect(backend.type).toBe("backend");
  expect(backend.labels).toEqual(["http"]);
  return Object.fromEntries(
    [...backend.body.attributes].map(([name, value]) => [name, plain(value)]),
  );
}

/** dz refused the module: an error code, exit 1 and no tofu at all. */
async function expectRefused(result: DzResult, code: string): Promise<void> {
  expect(result.stderr).toContain(code);
  expect(result.exitCode).toBe(1);
  expect(await tofu.invocations()).toEqual([]);
}

describe("dz tofu: the wrapped command", () => {
  test("runs a quiet init, then the user's command verbatim", async () => {
    const result = await tofu.run(api, ["tofu", "plan", "-out=plan.bin"]);
    expect(result.exitCode).toBe(0);
    const [init, command] = await initAndCommand();
    expect(init.args[0]).toBe("init");
    expect([...init.args].sort()).toEqual(
      ["init", "-input=false", "-reconfigure"].sort(),
    );
    expect(command.args).toEqual(["plan", "-out=plan.bin"]);
  });

  test("dz tf is an alias of dz tofu", async () => {
    const result = await tofu.run(api, ["tf", "plan", "-out=plan.bin"]);
    expect(result.exitCode).toBe(0);
    const [, command] = await initAndCommand();
    expect(command.args).toEqual(["plan", "-out=plan.bin"]);
  });

  test("a leading -- is stripped and the rest passed on", async () => {
    const result = await tofu.run(api, ["tofu", "--", "plan", "-var", "x=1"]);
    expect(result.exitCode).toBe(0);
    expect((await initAndCommand())[1].args).toEqual(["plan", "-var", "x=1"]);
  });

  test("only the leading -- is stripped; a later one is passed on", async () => {
    const result = await tofu.run(api, ["tofu", "--", "console", "--", "x"]);
    expect(result.exitCode).toBe(0);
    expect((await initAndCommand())[1].args).toEqual(["console", "--", "x"]);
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
    const result = await tofu.run(api, ["tofu", ...args]);
    expect(result.exitCode).toBe(0);
    expect((await initAndCommand())[1].args).toEqual(args);
  });

  test("an argument that merely says init is not the init subcommand", async () => {
    const args = ["workspace", "new", "init"];
    const result = await tofu.run(api, ["tofu", ...args]);
    expect(result.exitCode).toBe(0);
    expect((await initAndCommand())[1].args).toEqual(args);
  });

  test("exits with the command's exit code", async () => {
    await tofu.configure({ exit: 7 });
    const result = await tofu.run(api, ["tofu", "apply"]);
    expect(result.exitCode).toBe(7);
  });

  test("passes exit code 2 through rather than treating it as usage", async () => {
    await tofu.configure({ exit: 2 });
    const result = await tofu.run(api, ["tofu", "plan", "-detailed-exitcode"]);
    expect(result.exitCode).toBe(2);
  });

  test("the command's stdout and stderr reach the terminal", async () => {
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.stdout).toContain("CMD-STDOUT-MARKER");
    expect(result.stderr).toContain("CMD-STDERR-MARKER");
  });

  test("a successful init prints nothing", async () => {
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const all = result.stdout + result.stderr;
    expect(all).not.toContain("INIT-STDOUT-MARKER");
    expect(all).not.toContain("INIT-STDERR-MARKER");
  });

  test("a failing init shows its output, skips the command and exits with init's code", async () => {
    await tofu.configure({ initExit: 3 });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(3);
    const all = result.stdout + result.stderr;
    expect(all).toContain("INIT-STDOUT-MARKER");
    expect(all).toContain("INIT-STDERR-MARKER");
    expect(only(await tofu.invocations()).isInit).toBe(true);
  });

  test("runs init and the command in dz's current directory", async () => {
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    for (const run of await initAndCommand()) {
      expect(realpathSync(run.cwd)).toBe(realpathSync(tofu.moduleDir));
    }
  });

  test("init keeps a leading -chdir and the command is still verbatim", async () => {
    const result = await tofu.run(
      api,
      ["tofu", "-chdir=infra", "plan", "-out=x"],
      { cwd: tofu.sandbox.root },
    );
    expect(result.exitCode).toBe(0);
    const [init, command] = await initAndCommand();
    expect(init.args.slice(0, 2)).toEqual(["-chdir=infra", "init"]);
    expect(init.args.slice(2).sort()).toEqual(
      ["-input=false", "-reconfigure"].sort(),
    );
    expect(command.args).toEqual(["-chdir=infra", "plan", "-out=x"]);
  });
});

describe("dz tofu init", () => {
  test("runs a single init with -reconfigure added", async () => {
    const result = await tofu.run(api, ["tofu", "init", "-upgrade"]);
    expect(result.exitCode).toBe(0);
    const init = only(await tofu.invocations());
    expect(init.args[0]).toBe("init");
    expect([...init.args].sort()).toEqual(
      ["init", "-upgrade", "-reconfigure"].sort(),
    );
  });

  test("does not add a second -reconfigure", async () => {
    const args = ["init", "-reconfigure", "-upgrade"];
    const result = await tofu.run(api, ["tofu", ...args]);
    expect(result.exitCode).toBe(0);
    expect(only(await tofu.invocations()).args).toEqual(args);
  });

  test("dz tofu -- init is also a single init", async () => {
    const result = await tofu.run(api, ["tofu", "--", "init"]);
    expect(result.exitCode).toBe(0);
    expect(only(await tofu.invocations()).args).toEqual([
      "init",
      "-reconfigure",
    ]);
  });

  test("init after -chdir is also a single init", async () => {
    const result = await tofu.run(api, ["tofu", "-chdir=infra", "init"], {
      cwd: tofu.sandbox.root,
    });
    expect(result.exitCode).toBe(0);
    expect(only(await tofu.invocations()).args).toEqual([
      "-chdir=infra",
      "init",
      "-reconfigure",
    ]);
  });

  test("shows init's output and exits with its exit code", async () => {
    await tofu.configure({ initExit: 5 });
    const result = await tofu.run(api, ["tofu", "init"]);
    expect(result.exitCode).toBe(5);
    expect(await tofu.invocations()).toHaveLength(1);
    expect(result.stdout).toContain("INIT-STDOUT-MARKER");
  });
});

describe("dz tofu: tofu's environment", () => {
  test("DENIZ_API_URL is a loopback proxy, not the API", async () => {
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    for (const run of await initAndCommand()) {
      expect(run.env.DENIZ_API_URL ?? "").toMatch(PROXY_URL);
      expect(run.env.DENIZ_API_URL).not.toBe(api.url);
    }
  });

  test("DENIZ_TOKEN is a secret of the run, never an access token", async () => {
    await tofu.run(api, ["tofu", "plan"]);
    await tofu.run(api, ["tofu", "plan"]);
    const secrets = (await tofu.invocations()).map((r) => r.env.DENIZ_TOKEN);
    expect(secrets).toHaveLength(4);
    const [first = "", firstAgain, second = "", secondAgain] = secrets;
    expect(first).not.toBe("");
    expect(second).not.toBe("");
    expect(firstAgain).toBe(first);
    expect(secondAgain).toBe(second);
    expect(second).not.toBe(first);
    expect(api.issuedAccess.length).toBeGreaterThan(0);
    expect(api.issuedAccess).not.toContain(first);
    expect(api.issuedAccess).not.toContain(second);
  });

  test("a DENIZ_TOKEN and DENIZ_API_URL set outside do not reach tofu", async () => {
    await tofu.run(api, ["tofu", "plan"], {
      env: { DENIZ_TOKEN: "outer-token", DENIZ_API_URL: api.url },
    });
    for (const run of await initAndCommand()) {
      expect(run.env.DENIZ_TOKEN).not.toBe("outer-token");
      expect(run.env.DENIZ_API_URL).not.toBe(api.url);
    }
  });

  test("client secrets and the token command are removed", async () => {
    api.validTokens.add("command-token");
    const command = await TokenCommand.create(tofu.sandbox, ["command-token"]);
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: {
        DZ_ACCESS_TOKEN_COMMAND: command.line,
        DENIZ_CLIENT_SECRET: "provider-secret",
      },
    });
    expect(result.exitCode).toBe(0);
    for (const run of await initAndCommand()) {
      expect(Object.keys(run.env)).not.toContain("DZ_CLIENT_SECRET");
      expect(Object.keys(run.env)).not.toContain("DENIZ_CLIENT_SECRET");
      expect(Object.keys(run.env)).not.toContain("DZ_ACCESS_TOKEN_COMMAND");
      const values = Object.values(run.env).join("\n");
      expect(values).not.toContain("command-token");
      expect(values).not.toContain(CI_CLIENT_SECRET);
      expect(values).not.toContain("provider-secret");
    }
  });

  test("a platform backend is addressed through the proxy with the run's secret", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    for (const { env } of await initAndCommand()) {
      const state = `${env.DENIZ_API_URL}/platform/v1/tfstate/shop`;
      expect(env.TF_HTTP_ADDRESS).toBe(state);
      expect(env.TF_HTTP_LOCK_ADDRESS).toBe(`${state}/lock`);
      expect(env.TF_HTTP_UNLOCK_ADDRESS).toBe(`${state}/unlock`);
      expect(env.TF_HTTP_USERNAME).toBe("dz");
      expect(env.TF_HTTP_PASSWORD).toBe(env.DENIZ_TOKEN ?? "missing");
    }
  });

  test("a backend without lock addresses gets none", async () => {
    await tofu.module({
      "backend.tf": httpBackend({
        address: `"${api.url}/platform/v1/tfstate/shop"`,
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const [, { env }] = await initAndCommand();
    expect(env.TF_HTTP_ADDRESS).toBe(
      `${env.DENIZ_API_URL}/platform/v1/tfstate/shop`,
    );
    expect(Object.keys(env)).not.toContain("TF_HTTP_LOCK_ADDRESS");
    expect(Object.keys(env)).not.toContain("TF_HTTP_UNLOCK_ADDRESS");
  });

  test("a backend an export wrote is recognised", async () => {
    const exported = await tofu.sandbox.run(api, [
      "group",
      "export",
      "-g",
      "shop",
      "--format",
      "tf",
      "--out",
      tofu.moduleDir,
    ]);
    expect(exported.exitCode).toBe(0);
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const [, { env }] = await initAndCommand();
    const state = `${env.DENIZ_API_URL}/platform/v1/tfstate/shop`;
    expect(env.TF_HTTP_ADDRESS).toBe(state);
    expect(env.TF_HTTP_LOCK_ADDRESS).toBe(`${state}/lock`);
    expect(env.TF_HTTP_UNLOCK_ADDRESS).toBe(`${state}/unlock`);
  });
});

describe("dz tofu: other backends are left alone", () => {
  const modules: Record<string, Record<string, string>> = {
    "no backend": { "main.tf": 'output "x" {\n  value = 1\n}\n' },
    "an s3 backend": {
      "backend.tf":
        'terraform {\n  backend "s3" {\n    bucket = "state"\n    key    = "shop"\n  }\n}\n',
    },
    "an http backend elsewhere": {
      "backend.tf": httpBackend({
        address: '"https://state.example.com/shop"',
        lock_address: '"https://state.example.com/shop/lock"',
      }),
    },
    "a platform backend that is commented out": {
      "backend.tf": `# terraform { backend "http" { address = "https://old.example.com/platform/v1/tfstate/shop" } }
/*
terraform {
  backend "http" {
    address = "https://old.example.com/platform/v1/tfstate/shop"
  }
}
*/
`,
    },
  };
  for (const [name, files] of Object.entries(modules)) {
    test(`${name}: no override and no TF_HTTP_ variables`, async () => {
      await tofu.module(files);
      const result = await tofu.run(api, ["tofu", "plan"]);
      expect(result.exitCode).toBe(0);
      for (const run of await initAndCommand()) {
        expect(run.files).toEqual(files);
        expect(Object.keys(run.env).filter((k) => TF_HTTP.includes(k))).toEqual(
          [],
        );
      }
    });
  }

  test("credentials set outside for another http backend are kept", async () => {
    await tofu.module({
      "backend.tf": httpBackend({
        address: '"https://state.example.com/shop"',
      }),
    });
    await tofu.run(api, ["tofu", "plan"], {
      env: { TF_HTTP_USERNAME: "me", TF_HTTP_PASSWORD: "mine" },
    });
    const [, { env }] = await initAndCommand();
    expect(env.TF_HTTP_USERNAME).toBe("me");
    expect(env.TF_HTTP_PASSWORD).toBe("mine");
  });
});

describe("dz tofu: the backend override", () => {
  test("keeps the backend's settings and drops addresses and credentials", async () => {
    await tofu.module({
      "backend.tf": platformBackend(api, {
        update_method: '"PUT"',
        retry_max: "5",
        skip_cert_verification: "false",
        username: '"someone"',
        password: '"backend-password"',
        headers: '{ Authorization = "Bearer backend-header" }',
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    for (const run of await initAndCommand()) {
      expect(backendSettings(overrideIn(run))).toEqual({
        lock_method: "POST",
        unlock_method: "POST",
        update_method: "PUT",
        retry_max: 5,
        skip_cert_verification: false,
      });
    }
  });

  test("finds the backend among other blocks, comments, strings and heredocs", async () => {
    await tofu.module({
      "main.tf": `# backend "http" { address = "https://old.example.com/platform/v1/tfstate/x" }
locals {
  brace = "} terraform { \${1 + 1}"
  text  = <<-EOT
    terraform {
      backend "http" { address = "https://doc.example.com/platform/v1/tfstate/x" }
  EOT
}

terraform {
  required_version = ">= 1.6.0" /* } */
  backend "http" {
    address     = "${api.url}/platform/v1/tfstate/shop" # } trailing
    // lock_address = "https://old.example.com/platform/v1/tfstate/x/lock"
    lock_method = "LOCK"
  }
}
`,
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    const [, command] = await initAndCommand();
    expect(backendSettings(overrideIn(command))).toEqual({
      lock_method: "LOCK",
    });
    expect(command.env.TF_HTTP_ADDRESS).toBe(
      `${command.env.DENIZ_API_URL}/platform/v1/tfstate/shop`,
    );
    expect(Object.keys(command.env)).not.toContain("TF_HTTP_LOCK_ADDRESS");
  });

  test("the module's own files are untouched and the override is gone afterwards", async () => {
    const files = { "backend.tf": platformBackend(api), "main.tf": "" };
    await tofu.module(files);
    const result = await tofu.run(api, ["tofu", "apply"]);
    expect(result.exitCode).toBe(0);
    const [, command] = await initAndCommand();
    expect(command.files).toEqual({
      ...files,
      [OVERRIDE_FILE]: overrideIn(command),
    });
    expect(await tofu.sandbox.filesUnder(tofu.moduleDir)).toHaveLength(2);
    expect(await Bun.file(join(tofu.moduleDir, "backend.tf")).text()).toBe(
      files["backend.tf"],
    );
  });

  test("is written to and removed from the -chdir directory", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    const result = await tofu.run(api, ["tofu", "-chdir=infra", "plan"], {
      cwd: tofu.sandbox.root,
    });
    expect(result.exitCode).toBe(0);
    for (const run of await initAndCommand()) {
      expect(Object.keys(run.files)).toContain(OVERRIDE_FILE);
      expect(Object.keys(run.env)).toContain("TF_HTTP_ADDRESS");
    }
    expect(existsSync(tofu.overridePath)).toBe(false);
    expect(existsSync(join(tofu.sandbox.root, OVERRIDE_FILE))).toBe(false);
  });

  test("is removed when the command fails", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    await tofu.configure({ exit: 1 });
    const result = await tofu.run(api, ["tofu", "apply"]);
    expect(result.exitCode).toBe(1);
    overrideIn((await initAndCommand())[1]);
    expect(existsSync(tofu.overridePath)).toBe(false);
  });

  test("is removed when init fails", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    await tofu.configure({ initExit: 4 });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(4);
    overrideIn(only(await tofu.invocations()));
    expect(existsSync(tofu.overridePath)).toBe(false);
  });

  test("a file of that name dz did not write is OVERRIDE_CONFLICT and kept", async () => {
    const mine = 'terraform {\n  backend "http" {}\n}\n';
    await tofu.module({
      "backend.tf": platformBackend(api),
      [OVERRIDE_FILE]: mine,
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "OVERRIDE_CONFLICT");
    expect(await Bun.file(tofu.overridePath).text()).toBe(mine);
  });

  test("one a killed dz left behind is replaced and removed", async () => {
    await tofu.module({ "backend.tf": platformBackend(api) });
    await tofu.run(api, ["tofu", "plan"]);
    const left = overrideIn((await initAndCommand())[1]);
    await tofu.module({ [OVERRIDE_FILE]: left });
    const result = await tofu.run(api, ["tofu", "plan"]);
    expect(result.exitCode).toBe(0);
    expect(await tofu.invocations()).toHaveLength(4);
    expect(existsSync(tofu.overridePath)).toBe(false);
  });
});

describe("dz tofu: backends it refuses", () => {
  const elsewhere = "https://api.example.com/platform/v1/tfstate/shop";

  test("platform state on another origin is BACKEND_MISMATCH", async () => {
    await tofu.module({
      "backend.tf": httpBackend({ address: `"${elsewhere}"` }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "BACKEND_MISMATCH");
    expect(existsSync(tofu.overridePath)).toBe(false);
  });

  test("another port on the API's host is another origin", async () => {
    const port = Number(new URL(api.url).port) === 9 ? 10 : 9;
    await tofu.module({
      "backend.tf": httpBackend({
        address: `"http://127.0.0.1:${port}/platform/v1/tfstate/shop"`,
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "BACKEND_MISMATCH");
  });

  test("a lock address on another origin is BACKEND_MISMATCH", async () => {
    await tofu.module({
      "backend.tf": platformBackend(api, {
        lock_address: `"${elsewhere}/lock"`,
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "BACKEND_MISMATCH");
  });

  test("an interpolated platform state address is BACKEND_UNSUPPORTED", async () => {
    await tofu.module({
      "backend.tf": httpBackend({
        address: '"${var.api}/platform/v1/tfstate/shop"',
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "BACKEND_UNSUPPORTED");
    expect(existsSync(tofu.overridePath)).toBe(false);
  });

  test("a platform state address built by a function is BACKEND_UNSUPPORTED", async () => {
    await tofu.module({
      "backend.tf": httpBackend({
        address: 'format("%s/platform/v1/tfstate/shop", var.api)',
      }),
    });
    const result = await tofu.run(api, ["tofu", "plan"]);
    await expectRefused(result, "BACKEND_UNSUPPORTED");
  });
});

describe("dz tofu: no token, no tofu", () => {
  test("signed out fails NOT_SIGNED_IN", async () => {
    const result = await tofu.run(api, ["tofu", "plan"], { auth: "session" });
    await expectRefused(result, "NOT_SIGNED_IN");
  });

  test("a refused client secret fails", async () => {
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: { DZ_CLIENT_SECRET: "wrong" },
    });
    expect(result.exitCode).toBe(1);
    expect(await tofu.invocations()).toEqual([]);
  });

  test("a failing token command fails TOKEN_COMMAND_FAILED", async () => {
    const result = await tofu.run(api, ["tofu", "plan"], {
      env: { DZ_ACCESS_TOKEN_COMMAND: "exit 4" },
    });
    await expectRefused(result, "TOKEN_COMMAND_FAILED");
  });

  test("an expired session whose refresh is refused fails NOT_SIGNED_IN", async () => {
    api.sessionExpiresIn = 10;
    expect((await login(tofu.sandbox, api)).result.exitCode).toBe(0);
    api.refreshError = "invalid_grant";
    const result = await tofu.run(api, ["tofu", "plan"], { auth: "session" });
    await expectRefused(result, "NOT_SIGNED_IN");
  });
});

describe("dz tofu: finding the binary", () => {
  async function runWithPath(
    names: string[],
    env: Record<string, string> = {},
  ) {
    for (const name of names) await tofu.install(name);
    return await tofu.sandbox.run(api, ["tofu", "version"], {
      cwd: tofu.moduleDir,
      env: { PATH: join(tofu.fakeDir, "bin"), ...env },
    });
  }

  async function startedAs(): Promise<string[]> {
    return (await tofu.invocations()).map((run) => run.as);
  }

  test("$DZ_TOFU wins over tofu and terraform on PATH", async () => {
    const custom = await tofu.install("custom-tofu");
    const result = await runWithPath(["tofu", "terraform"], {
      DZ_TOFU: custom,
    });
    expect(result.exitCode).toBe(0);
    expect(await startedAs()).toEqual(["custom-tofu", "custom-tofu"]);
  });

  test("tofu on PATH is preferred over terraform", async () => {
    const result = await runWithPath(["tofu", "terraform"]);
    expect(result.exitCode).toBe(0);
    expect(await startedAs()).toEqual(["tofu", "tofu"]);
  });

  test("terraform on PATH is used when there is no tofu", async () => {
    const result = await runWithPath(["terraform"]);
    expect(result.exitCode).toBe(0);
    expect(await startedAs()).toEqual(["terraform", "terraform"]);
  });

  test("with neither, it fails TOFU_NOT_FOUND with exit code 1", async () => {
    await mkdir(join(tofu.fakeDir, "bin"), { recursive: true });
    await expectRefused(await runWithPath([]), "TOFU_NOT_FOUND");
  });
});
