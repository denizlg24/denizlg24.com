import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type AgentDeploymentRequest,
  agentDeploymentRequestSchema,
  type ForgeHostSnapshot,
  forgeHostSnapshotSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

import type { Exec, ExecOptions, ExecResult } from "./exec";

type DeploymentRequestInput = z.input<typeof agentDeploymentRequestSchema>;
type HostSnapshotInput = z.input<typeof forgeHostSnapshotSchema>;

/**
 * Test-only. Parsed rather than cast so the schema's defaults fill in every
 * optional section — which is the whole point: a test that only cares about CPU
 * should not have to restate the sensor, disk and process arrays every time one
 * more field is collected.
 */
export function hostSnapshot(
  overrides: Partial<HostSnapshotInput> = {},
): ForgeHostSnapshot {
  return forgeHostSnapshotSchema.parse({
    cpu: {
      usagePercent: 10,
      cores: 4,
      load1: 0.1,
      load5: 0.2,
      load15: 0.3,
      temperatureCelsius: 42,
    },
    memory: {
      totalBytes: 100,
      usedBytes: 50,
      availableBytes: 50,
      usagePercent: 50,
    },
    ...overrides,
  });
}

/**
 * Test-only. Parsed through the schema rather than cast, so a contract change
 * breaks the fixtures instead of letting the tests keep asserting on a shape
 * production no longer accepts.
 */
export function deploymentRequest(
  overrides: Partial<DeploymentRequestInput> = {},
): AgentDeploymentRequest {
  return agentDeploymentRequestSchema.parse({
    deploymentId: crypto.randomUUID(),
    targetId: crypto.randomUUID(),
    projectSlug: "hello-world",
    kind: "preview",
    hostname: "hello-world-abc123.denizlg24.com",
    repository: {
      owner: "denizlg24",
      name: "hello-world",
      ref: "refs/heads/main",
      sha: "0".repeat(40),
    },
    build: {},
    runtime: {},
    timeouts: {},
    ...overrides,
  });
}

export type ExecResponder = (
  options: ExecOptions,
) => Promise<Partial<ExecResult> | undefined> | Partial<ExecResult> | undefined;

export interface FakeExec {
  exec: Exec;
  calls: ExecOptions[];
  commands: string[];
  find: (needle: string) => ExecOptions | undefined;
}

/** Test-only. Every command succeeds silently unless the responder says otherwise. */
export function fakeExec(responder: ExecResponder = () => undefined): FakeExec {
  const calls: ExecOptions[] = [];
  const exec: Exec = async (options) => {
    calls.push(options);
    const response = (await responder(options)) ?? {};
    return {
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      aborted: false,
      ...response,
    };
  };
  return {
    exec,
    calls,
    get commands() {
      return calls.map((call) => call.command.join(" "));
    },
    find: (needle) =>
      calls.find((call) => call.command.join(" ").includes(needle)),
  };
}

/** Test-only. Carries `fetch`'s extra properties so no cast is needed. */
export function fakeFetch(
  handler: (
    input: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>,
): typeof fetch {
  return Object.assign(handler, { preconnect: () => {} });
}

export async function withTempDir<T>(
  body: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "forge-agent-"));
  try {
    return await body(dir);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const loadedConfigSchema = z.object({
  apps: z.object({
    http: z.object({
      servers: z.record(
        z.string(),
        z.object({
          routes: z.array(
            z.object({
              match: z
                .array(z.object({ host: z.array(z.string()) }))
                .optional(),
              handle: z.array(
                z.object({
                  handler: z.string(),
                  upstreams: z.array(z.object({ dial: z.string() })).optional(),
                  headers: z
                    .object({ Location: z.array(z.string()).optional() })
                    .optional(),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  }),
});

/** Hostname to the upstream it proxies to, or `-> location` for a redirect. */
export type ServedNames = Record<string, string>;

/**
 * Test-only. What a client asking for each hostname would get, read from the
 * document Caddy is given. The first matching route wins, as it does in Caddy,
 * and `auth ` marks a name that goes through the preview gateway first.
 */
export function servedNames(document: string): ServedNames {
  const config = loadedConfigSchema.parse(JSON.parse(document));
  const names: ServedNames = {};
  for (const route of config.apps.http.servers.forge?.routes ?? []) {
    const proxies = route.handle.filter(
      (handler) => handler.handler === "reverse_proxy",
    );
    const location = route.handle.flatMap(
      (handler) => handler.headers?.Location ?? [],
    )[0];
    const upstream = proxies.at(-1)?.upstreams?.[0]?.dial;
    const answer =
      upstream === undefined
        ? `-> ${location?.replace("{http.request.uri}", "")}`
        : `${proxies.length > 1 ? "auth " : ""}${upstream}`;
    for (const host of route.match?.flatMap((match) => match.host) ?? []) {
      names[host] ??= answer;
    }
  }
  return names;
}

export interface FakeCaddyAdmin {
  /** Every document posted, rejected ones included. */
  loads: ServedNames[];
  /** What Caddy is serving: the last document it accepted. */
  readonly current: ServedNames;
  /** Set to refuse a document, as Caddy does with a 400. */
  reject: (names: ServedNames) => boolean;
  onAccepted: (names: ServedNames) => void;
  implementation: typeof fetch;
}

/** Test-only. A Caddy admin API that keeps its old config when it refuses one. */
export function fakeCaddyAdmin(): FakeCaddyAdmin {
  const loads: ServedNames[] = [];
  let current: ServedNames = {};
  const admin: FakeCaddyAdmin = {
    loads,
    get current() {
      return current;
    },
    reject: () => false,
    onAccepted: () => {},
    implementation: fakeFetch(async (_url, init) => {
      const names = servedNames(String(init?.body));
      loads.push(names);
      if (admin.reject(names)) {
        return new Response("bad handler", { status: 400 });
      }
      current = names;
      admin.onAccepted(names);
      return new Response("", { status: 200 });
    }),
  };
  return admin;
}

export interface FakeContainer {
  id: string;
  deploymentId: string;
  targetId: string;
  kind: string;
  port: number;
  running: boolean;
}

export interface FakeDocker extends FakeExec {
  containers: FakeContainer[];
  running: () => string[];
}

/**
 * Test-only. Docker with a memory: `run`, `stop` and `rm` change what `ps`
 * lists, and `ps` honours its label filters. A command given an already
 * aborted signal does nothing, as a killed child process would.
 */
export function fakeDocker(
  initial: readonly FakeContainer[] = [],
  hooks: {
    before?: (
      verb: string,
      container: FakeContainer | undefined,
    ) => Partial<ExecResult> | undefined;
    after?: (verb: string, container: FakeContainer | undefined) => void;
  } = {},
): FakeDocker {
  const containers = initial.map((container) => ({ ...container }));
  const valuesOf = (command: readonly string[], flag: string) =>
    command.filter((_part, index) => command[index - 1] === flag);
  const labelsOf = (container: FakeContainer): Record<string, string> => ({
    "forge.deployment": container.deploymentId,
    "forge.target": container.targetId,
    "forge.kind": container.kind,
  });

  const fake = fakeExec((options) => {
    const [binary, verb = ""] = options.command;
    if (options.signal?.aborted) return { exitCode: 1, aborted: true };
    if (binary !== "docker") return undefined;
    const reference = options.command.at(-1);
    const named = containers.find(
      (container) =>
        container.id === reference ||
        `dpl-${container.deploymentId}` === reference,
    );
    const override = hooks.before?.(verb, named);
    if (override !== undefined) return override;

    switch (verb) {
      case "ps": {
        const filters = valuesOf(options.command, "--filter")
          .filter((filter) => filter.startsWith("label="))
          .map((filter) => filter.slice("label=".length).split("="));
        const all =
          options.command.includes("--all") || options.command.includes("-a");
        return {
          stdout: containers
            .filter((container) => all || container.running)
            .filter((container) =>
              filters.every(
                ([key = "", value]) => labelsOf(container)[key] === value,
              ),
            )
            .map((container) => `${container.id}\t${container.deploymentId}\n`)
            .join(""),
        };
      }
      case "run": {
        const labels = Object.fromEntries(
          valuesOf(options.command, "--label").map((label) => [
            label.slice(0, label.indexOf("=")),
            label.slice(label.indexOf("=") + 1),
          ]),
        );
        const deploymentId = labels["forge.deployment"] ?? "";
        const container: FakeContainer = {
          id: `cid-${deploymentId}`,
          deploymentId,
          targetId: labels["forge.target"] ?? "",
          kind: labels["forge.kind"] ?? "",
          port: Number(
            valuesOf(options.command, "--publish")[0]?.split(":")[1],
          ),
          running: true,
        };
        containers.push(container);
        hooks.after?.(verb, container);
        return { stdout: `${container.id}\n` };
      }
      case "stop":
      case "rm": {
        if (!named) return { exitCode: 1, stderr: "No such container" };
        named.running = false;
        if (verb === "rm") containers.splice(containers.indexOf(named), 1);
        hooks.after?.(verb, named);
        return undefined;
      }
      case "inspect":
        return options.command.some((part) => part.includes(".State."))
          ? { stdout: named?.running ? "true false 0\n" : "false false 1\n" }
          : undefined;
      default:
        return undefined;
    }
  });

  return Object.assign(fake, {
    containers,
    running: () =>
      containers
        .filter((container) => container.running)
        .map((container) => container.deploymentId)
        .sort(),
  });
}
