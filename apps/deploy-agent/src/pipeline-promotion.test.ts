import { describe, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AgentPromotion,
  DeploymentBuildRecord,
  DeploymentStatusUpdate,
} from "@repo/schemas/cloud";

import { BuildLogStore } from "./build-log";
import type { ExecOptions } from "./exec";
import { deploymentRequest, fakeExec, withTempDir } from "./fixtures";
import { createDeploymentRunner, type PipelineOptions } from "./pipeline";
import { PortAllocator } from "./ports";
import { buildInputsDigest } from "./promotion";

const KEY = "build-inputs-key";
const SHA = "a1".repeat(20);
const IMAGE = `sha256:${"1".repeat(64)}`;
const OTHER_IMAGE = `sha256:${"2".repeat(64)}`;
const REFERENCE = `ghcr.io/denizlg24/forge/app@sha256:${"3".repeat(64)}`;
/** What production's build could read, and what only its container gets. */
const PRODUCTION = { API_URL: "https://production-url", TOKEN: "s3cr3t-token" };

interface World {
  /** Image references the host has, by the image they name. */
  images?: Record<string, string>;
  /** What pulling a reference brings in. */
  registry?: Record<string, string>;
  files?: Record<string, string>;
}

/** A docker with an image store, and a git that writes `files` on checkout. */
function host({ images = {}, registry = {}, files = {} }: World) {
  const store = new Map(Object.entries(images));
  /** Every image is found by its own id too. */
  const find = (reference: string) =>
    store.get(reference) ??
    [...store.values()].find((image) => image === reference);
  const inspect = (options: ExecOptions) => {
    const line = options.command.join(" ");
    if (/\{\{[^}]*\.State\b/.test(line)) return { stdout: "true\n" };
    const reference = options.command
      .slice(options.command.indexOf("inspect") + 1)
      .filter((part, index, parts) => {
        const flag = parts[index - 1];
        return !part.startsWith("-") && flag !== "--format" && flag !== "-f";
      })
      .join(" ");
    const image = find(reference);
    if (image === undefined)
      return { exitCode: 1, stderr: `No such image: ${reference}` };
    if (line.includes(".Size")) return { stdout: "4096\n" };
    if (line.includes(".Id")) return { stdout: `${image}\n` };
    if (line.includes("{{")) return { stdout: "null\n" };
    return { stdout: JSON.stringify([{ Id: image, Size: 4096 }]) };
  };
  return fakeExec(async (options) => {
    const [binary, ...rest] = options.command;
    if (binary === "git") {
      if (rest.includes("checkout") && options.cwd)
        for (const [name, contents] of Object.entries(files)) {
          await mkdir(options.cwd, { recursive: true });
          await writeFile(join(options.cwd, name), contents);
        }
      return undefined;
    }
    if (binary !== "docker") return undefined;
    const words = rest[0] === "image" ? rest.slice(1) : rest;
    switch (words[0]) {
      case "inspect":
        return inspect(options);
      case "pull": {
        const reference = words.at(-1) ?? "";
        const image = registry[reference];
        if (image === undefined)
          return { exitCode: 1, stderr: `manifest unknown: ${reference}` };
        store.set(reference, image);
        return undefined;
      }
      case "tag": {
        const [source = "", target = ""] = words.slice(-2);
        const image = find(source);
        if (image === undefined)
          return { exitCode: 1, stderr: "No such image" };
        store.set(target, image);
        return undefined;
      }
      case "run":
        return { stdout: "container-abc\n" };
      case "build":
      case "buildx": {
        for (const [index, word] of rest.entries())
          if (word === "--tag" || word === "-t")
            store.set(rest[index + 1] ?? "", IMAGE);
        return undefined;
      }
      default:
        return undefined;
    }
  });
}

type Exec = ReturnType<typeof host>;

function recordOf(
  env: Record<string, string>,
  overrides: Partial<Pick<DeploymentBuildRecord, "args" | "builder">> = {},
): DeploymentBuildRecord {
  const { repository, build } = deploymentRequest({
    repository: { owner: "denizlg24", name: "app", ref: "main", sha: SHA },
  });
  const builder = overrides.builder ?? "dockerfile";
  const args = overrides.args === undefined ? ["API_URL"] : overrides.args;
  return {
    imageId: IMAGE,
    builder,
    args,
    inputs: buildInputsDigest({
      key: KEY,
      request: { repository, build },
      builder,
      args,
      env,
    }),
  };
}

async function run(
  exec: Exec,
  promote: AgentPromotion | undefined,
  overrides: Partial<PipelineOptions> = {},
) {
  return await withTempDir(async (dir) => {
    const updates: DeploymentStatusUpdate[] = [];
    const published: number[] = [];
    const logs = new BuildLogStore({ root: join(dir, "logs") });
    const runner = createDeploymentRunner({
      exec: exec.exec,
      logs,
      ports: new PortAllocator({ probe: async () => false }),
      routes: {
        publish: async (route) => {
          published.push(route.port);
        },
        withdraw: async () => {},
      },
      buildRoot: join(dir, "builds"),
      network: "forge-apps",
      buildMemoryLimit: "6144m",
      drainMs: 10_000,
      healthPollMs: 1,
      healthProbe: async () => 200,
      sleep: async () => {},
      buildInputsKey: KEY,
      secrets: async () => ({ cloneToken: null, env: { ...PRODUCTION } }),
      ...overrides,
    });
    const request = deploymentRequest({
      kind: "production",
      projectSlug: "app",
      repository: { owner: "denizlg24", name: "app", ref: "main", sha: SHA },
      build: { ...(promote === undefined ? {} : { promote }) },
    });
    let failure: string | null = null;
    let final: DeploymentStatusUpdate | null = null;
    try {
      final = await runner(request, {
        signal: new AbortController().signal,
        report: async (update) => {
          updates.push(update);
        },
        releaseBuildSlot: () => {},
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    if (final?.status === "failed") failure = final.error ?? "";
    const file = Bun.file(logs.pathFor(request.deploymentId));
    const log = (await file.exists()) ? await file.text() : "";
    return { request, updates, final, failure, published, log };
  });
}

const promotion = (
  record: DeploymentBuildRecord,
  reference: string | null = null,
): AgentPromotion => ({ deploymentId: crypto.randomUUID(), reference, record });

function dockerRun(exec: Exec): ExecOptions | undefined {
  return exec.calls.find(
    ({ command }) => command[0] === "docker" && command[1] === "run",
  );
}

/** Commands that check a repository out or build an image. */
function buildCommands(exec: Exec): string[] {
  return exec.commands.filter((command) =>
    /^git\b|^nixpacks\b|^docker (image )?(build|buildx)\b|^buildctl\b/.test(
      command,
    ),
  );
}

const buildRecords = (updates: DeploymentStatusUpdate[], status: string) =>
  updates
    .filter((update) => update.status === status)
    .map((update) => update.buildRecord ?? null);

describe("a run that promotes an image", () => {
  it("starts the host's image with production's environment and builds nothing", async () => {
    const exec = host({ images: { "forge/app:dev": IMAGE } });
    const record = recordOf(PRODUCTION);

    const { final, failure, published, request } = await run(
      exec,
      promotion(record, REFERENCE),
    );

    expect(failure).toBeNull();
    expect(final?.status).toBe("ready");
    expect(published).toHaveLength(1);
    expect(buildCommands(exec)).toEqual([]);
    expect(exec.commands.filter((line) => /\bpull\b/.test(line))).toEqual([]);

    const started = dockerRun(exec);
    expect(started?.env).toMatchObject(PRODUCTION);
    // The image it ran is the recorded one, by id or under the run's own tag.
    const ran = started?.command.find(
      (part) => part === IMAGE || part.startsWith("forge/app:"),
    );
    expect(ran).toBeDefined();
    if (ran !== IMAGE) {
      expect(ran).toContain(request.deploymentId.slice(0, 8));
      expect(
        exec.commands.some(
          (line) => /\btag\b/.test(line) && line.includes(IMAGE),
        ),
      ).toBe(true);
    }
  });

  it("does not move the latest tag", async () => {
    const exec = host({ images: { "forge/app:dev": IMAGE } });
    const { failure } = await run(exec, promotion(recordOf(PRODUCTION)));
    expect(failure).toBeNull();
    expect(exec.commands.filter((line) => line.includes(":latest"))).toEqual(
      [],
    );
  });

  it("repeats the record with its deploying and ready reports", async () => {
    const record = recordOf(PRODUCTION);
    const { updates } = await run(
      host({ images: { "forge/app:dev": IMAGE } }),
      promotion(record),
    );
    for (const status of ["deploying", "ready"]) {
      const records = buildRecords(updates, status);
      expect(records.length).toBeGreaterThan(0);
      expect(records.filter((entry) => entry !== null)).not.toEqual([]);
      for (const entry of records.filter((item) => item !== null))
        expect(entry).toEqual(record);
    }
  });

  it("pulls the archived image when the host no longer has it", async () => {
    const exec = host({ registry: { [REFERENCE]: IMAGE } });
    const { failure, final } = await run(
      exec,
      promotion(recordOf(PRODUCTION), REFERENCE),
    );
    expect(failure).toBeNull();
    expect(final?.status).toBe("ready");
    const pulls = exec.commands.filter((line) => /^docker .*pull\b/.test(line));
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toContain(REFERENCE);
    expect(buildCommands(exec)).toEqual([]);
    expect(dockerRun(exec)).toBeDefined();
  });

  const unavailable: [string, World, string | null][] = [
    ["has neither the image nor an archive", {}, null],
    ["cannot pull the archive", {}, REFERENCE],
    [
      "only has another image of the site",
      { images: { "forge/app:latest": OTHER_IMAGE } },
      null,
    ],
  ];
  it.each(unavailable)(
    "fails when the host %s, and never builds",
    async (_, world, reference) => {
      const exec = host({
        files: { Dockerfile: "FROM a\nARG API_URL\n" },
        ...world,
      });
      const { failure, published } = await run(
        exec,
        promotion(recordOf(PRODUCTION), reference),
      );
      expect(failure).toMatch(/\S/);
      expect(published).toEqual([]);
      expect(dockerRun(exec)).toBeUndefined();
      expect(buildCommands(exec)).toEqual([]);
    },
  );

  describe("whose build would have read something else", () => {
    const DEV = { API_URL: "https://dev-url", TOKEN: "dev-token" };
    const cases: [string, DeploymentBuildRecord][] = [
      ["another value of a build argument", recordOf(DEV)],
      ["a build argument dev did not have", recordOf({ TOKEN: "x" })],
      [
        "another environment, all of it readable",
        recordOf(DEV, { args: null }),
      ],
      [
        "another commit",
        {
          ...recordOf(PRODUCTION),
          inputs: buildInputsDigest({
            key: KEY,
            request: deploymentRequest({
              repository: {
                owner: "denizlg24",
                name: "app",
                ref: "main",
                sha: "b2".repeat(20),
              },
            }),
            builder: "dockerfile",
            args: ["API_URL"],
            env: PRODUCTION,
          }),
        },
      ],
      [
        "a digest made with another key",
        {
          ...recordOf(PRODUCTION),
          inputs: "f".repeat(64),
        },
      ],
    ];
    it.each(cases)(
      "%s is refused before a container starts",
      async (_, record) => {
        const exec = host({
          images: { "forge/app:dev": IMAGE },
          registry: { [REFERENCE]: IMAGE },
          files: { Dockerfile: "FROM a\nARG API_URL\n" },
        });
        const { failure, updates, log, published } = await run(
          exec,
          promotion(record, REFERENCE),
        );
        expect(failure).toMatch(/inputs/i);
        expect(dockerRun(exec)).toBeUndefined();
        expect(published).toEqual([]);
        expect(buildCommands(exec)).toEqual([]);
        expect(updates.map(({ status }) => status)).not.toContain("ready");
        const told = [failure, log, JSON.stringify(updates)].join("\n");
        for (const value of [
          ...Object.values(PRODUCTION),
          ...Object.values(DEV),
        ])
          expect(told).not.toContain(value);
      },
    );

    it("a variable the build could not read is not a difference", async () => {
      const exec = host({ images: { "forge/app:dev": IMAGE } });
      const record = recordOf({ API_URL: PRODUCTION.API_URL, TOKEN: "dev" });
      const { failure } = await run(exec, promotion(record));
      expect(failure).toBeNull();
      expect(dockerRun(exec)?.env).toMatchObject(PRODUCTION);
    });
  });

  it("still has to pass the health check", async () => {
    const exec = host({ images: { "forge/app:dev": IMAGE } });
    let clock = 0;
    const { failure, published, updates } = await run(
      exec,
      promotion(recordOf(PRODUCTION)),
      {
        healthProbe: async () => 500,
        now: () => {
          clock += 5_000;
          return clock;
        },
      },
    );
    expect(failure).toMatch(/\S/);
    expect(dockerRun(exec)).toBeDefined();
    expect(published).toEqual([]);
    expect(updates.map(({ status }) => status)).not.toContain("ready");
    expect(buildCommands(exec)).toEqual([]);
  });

  it("fails rather than builds when the agent has no key to check with", async () => {
    const exec = host({ images: { "forge/app:dev": IMAGE } });
    const { failure } = await run(exec, promotion(recordOf(PRODUCTION)), {
      buildInputsKey: undefined,
    });
    expect(failure).toMatch(/\S/);
    expect(dockerRun(exec)).toBeUndefined();
    expect(buildCommands(exec)).toEqual([]);
  });
});

describe("a run that builds", () => {
  const files = { Dockerfile: "FROM a\nARG API_URL\nRUN make\n" };

  it("records its image and inputs with the deploying and ready reports", async () => {
    const { failure, updates } = await run(host({ files }), undefined);
    expect(failure).toBeNull();
    for (const status of ["deploying", "ready"]) {
      const [record] = buildRecords(updates, status).filter(
        (entry) => entry !== null,
      );
      expect(record).toBeDefined();
      expect(record?.imageId).toBe(IMAGE);
      expect(record?.builder).toBe("dockerfile");
      expect(record?.args).toContain("API_URL");
      expect(record?.args).not.toContain("TOKEN");
      // The digest a promotion of this image recomputes.
      expect(record?.inputs).toBe(
        recordOf(PRODUCTION, { args: record?.args ?? null }).inputs,
      );
    }
  });

  it("records that it could read everything when it mounts a secret", async () => {
    const { updates } = await run(
      host({
        files: {
          Dockerfile:
            "FROM a\nRUN --mount=type=secret,id=forge-env,required=false make\n",
        },
      }),
      undefined,
    );
    const [record] = buildRecords(updates, "ready");
    expect(record).toMatchObject({ imageId: IMAGE, args: null });
  });

  it("gives a record its image can be promoted with, and not with another value", async () => {
    const { updates } = await run(host({ files }), undefined);
    const record = buildRecords(updates, "ready")[0];
    if (!record) throw new Error("no record");
    const images = { "forge/app:dev": IMAGE };
    expect((await run(host({ images }), promotion(record))).failure).toBeNull();
    const changed = host({ images });
    const { failure } = await run(changed, promotion(record), {
      secrets: async () => ({
        cloneToken: null,
        env: { ...PRODUCTION, API_URL: "https://elsewhere" },
      }),
    });
    expect(failure).toMatch(/inputs/i);
    expect(dockerRun(changed)).toBeUndefined();
  });

  it("without a promotion is not turned away by a changed environment", async () => {
    const exec = host({ files });
    const { failure } = await run(exec, undefined, {
      secrets: async () => ({ cloneToken: null, env: { API_URL: "new" } }),
    });
    expect(failure).toBeNull();
    expect(buildCommands(exec)).not.toEqual([]);
  });
});
