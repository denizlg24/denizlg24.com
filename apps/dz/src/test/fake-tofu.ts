import { chmod, mkdir } from "node:fs/promises";
import { join } from "node:path";

import {
  type FakeTofuConfig,
  type Invocation,
  invocationSchema,
} from "./fake-tofu-protocol";
import {
  type DzResult,
  type FakeApi,
  type RunningDz,
  type RunOptions,
  Sandbox,
} from "./harness";
import { type RawRequest, type RawResponse, rawRequest } from "./raw-http";

export const OVERRIDE_FILE = "zzz_dz_override.tf";

/** The proxy as tofu sees it, driven from the test process. */
export interface Proxy {
  port: number;
  url: string;
  secret: string;
  env: Record<string, string>;
  /** A request exactly as given, without credentials. */
  raw(request: RawRequest): Promise<RawResponse>;
  /** A request carrying `Bearer <secret>`. */
  send(request: RawRequest): Promise<RawResponse>;
}

/** A sandbox with a module directory and a fake tofu installed. */
export class TofuSandbox {
  private constructor(
    readonly sandbox: Sandbox,
    readonly fakeDir: string,
    readonly moduleDir: string,
  ) {}

  static async create(): Promise<TofuSandbox> {
    const sandbox = await Sandbox.create();
    const fakeDir = join(sandbox.root, "fake");
    const moduleDir = join(sandbox.root, "infra");
    await mkdir(join(fakeDir, "bin"), { recursive: true });
    await mkdir(moduleDir, { recursive: true });
    return new TofuSandbox(sandbox, fakeDir, moduleDir);
  }

  /** Writes `bin/<name>` that runs the fake under that name. */
  async install(name: string): Promise<string> {
    const path = join(this.fakeDir, "bin", name);
    const bin = join(import.meta.dir, "fake-tofu-bin.ts");
    await Bun.write(
      path,
      `#!/bin/sh\nFAKE_TOFU_AS=${name} FAKE_TOFU_DIR=${JSON.stringify(this.fakeDir)} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(bin)} "$@"\n`,
    );
    await chmod(path, 0o755);
    return path;
  }

  async configure(config: FakeTofuConfig): Promise<void> {
    await Bun.write(join(this.fakeDir, "config.json"), JSON.stringify(config));
  }

  async module(files: Record<string, string>): Promise<void> {
    for (const [name, content] of Object.entries(files)) {
      await Bun.write(join(this.moduleDir, name), content);
    }
  }

  get overridePath(): string {
    return join(this.moduleDir, OVERRIDE_FILE);
  }

  private async read(name: string): Promise<string> {
    const file = Bun.file(join(this.fakeDir, name));
    return (await file.exists()) ? await file.text() : "";
  }

  async invocations(): Promise<Invocation[]> {
    const text = await this.read("log.jsonl");
    return text
      .slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => invocationSchema.parse(JSON.parse(line)));
  }

  async signals(): Promise<string[]> {
    return (await this.read("signals")).split("\n").filter((s) => s !== "");
  }

  /** The status the fake's unlock got, or its connection error. */
  async unlockOutcome(): Promise<string> {
    return await this.read("unlock");
  }

  private async options(options: RunOptions): Promise<RunOptions> {
    return {
      cwd: this.moduleDir,
      ...options,
      env: { DZ_TOFU: await this.install("dz-tofu-fake"), ...options.env },
    };
  }

  /** Runs dz in the module directory with the fake as `DZ_TOFU`. */
  async run(
    api: FakeApi,
    args: string[],
    options: RunOptions = {},
  ): Promise<DzResult> {
    return await this.sandbox.run(api, args, await this.options(options));
  }

  /** Starts dz and returns once the held tofu run is up. */
  async startHeld(
    api: FakeApi,
    config: FakeTofuConfig = {},
    options: RunOptions = {},
  ): Promise<{ dz: RunningDz; held: Invocation }> {
    const hold = config.hold ?? "command";
    await this.configure({ ...config, hold });
    const dz = await this.sandbox.start(
      api,
      ["tofu", "apply"],
      await this.options(options),
    );
    let ended: DzResult | null = null;
    dz.result.then((result) => {
      ended = result;
    });
    for (;;) {
      const held = (await this.invocations()).find(
        (run) => run.isInit === (hold === "init"),
      );
      if (held !== undefined) return { dz, held };
      if (ended !== null) {
        throw new Error(`dz ended first: ${JSON.stringify(ended)}`);
      }
      await Bun.sleep(10);
    }
  }

  /** Runs `use` against the proxy while tofu is up, then lets tofu finish. */
  async withProxy(
    api: FakeApi,
    use: (proxy: Proxy) => Promise<void>,
    options: RunOptions = {},
  ): Promise<DzResult> {
    const { dz, held } = await this.startHeld(api, {}, options);
    try {
      await use(proxyOf(held));
    } finally {
      await Bun.write(join(this.fakeDir, "release"), "");
      await dz.result;
    }
    return await dz.result;
  }

  async dispose(): Promise<void> {
    await this.sandbox.dispose();
  }
}

export function proxyOf(run: Invocation): Proxy {
  const url = run.env.DENIZ_API_URL ?? "";
  const secret = run.env.DENIZ_TOKEN ?? "";
  const port = Number(new URL(url).port);
  return {
    port,
    url,
    secret,
    env: run.env,
    raw: (request) => rawRequest(port, request),
    send: (request) =>
      rawRequest(port, {
        ...request,
        headers: { Authorization: `Bearer ${secret}`, ...request.headers },
      }),
  };
}

/** An `http` backend block; values are HCL expressions. */
export function httpBackend(settings: Record<string, string>): string {
  const lines = Object.entries(settings).map(
    ([name, value]) => `    ${name} = ${value}`,
  );
  return `terraform {\n  backend "http" {\n${lines.join("\n")}\n  }\n}\n`;
}

/** The backend `dz group export` writes for a group's state. */
export function platformBackend(
  api: FakeApi,
  extra: Record<string, string> = {},
): string {
  const address = `${api.url}/platform/v1/tfstate/shop`;
  return httpBackend({
    address: JSON.stringify(address),
    lock_address: JSON.stringify(`${address}/lock`),
    unlock_address: JSON.stringify(`${address}/unlock`),
    lock_method: '"POST"',
    unlock_method: '"POST"',
    ...extra,
  });
}
