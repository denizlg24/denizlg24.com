import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { BuildLog } from "./build-log";
import {
  deploymentRequest,
  type ExecResponder,
  type FakeContainer,
  fakeDocker,
  fakeExec,
  withTempDir,
} from "./fixtures";
import { PortAllocator } from "./ports";
import {
  APPS_CGROUP_PARENT,
  applyDeploymentEnv,
  containerCreateArgs,
  containerNameFor,
  cpuCeiling,
  healthUrl,
  loopbackOnlyRouteManager,
  type RouteManager,
  RunError,
  reapSuperseded,
  renderEnvArgs,
  resolveContainerPort,
  runDeployment,
  teardownDeployment,
} from "./run";

function recordingRoutes(): RouteManager & { published: string[] } {
  const published: string[] = [];
  return {
    published,
    publish: async (route) => {
      published.push(`${route.hostname}=${route.port}`);
    },
    withdraw: async () => {},
  };
}

const noSleep = async (): Promise<void> => {};

describe("renderEnvArgs", () => {
  it("puts names in argv and values in the child environment", () => {
    // `/proc/<pid>/cmdline` is world-readable and `/proc/<pid>/environ` is not,
    // so a value must never reach the command line.
    expect(renderEnvArgs({ A: "1", B: "two words" })).toEqual({
      args: ["--env", "A", "--env", "B"],
      env: { A: "1", B: "two words" },
    });
  });

  // Every one of these either failed the deployment outright or arrived at the
  // container altered, back when this rendered a `docker --env-file`.
  it("carries values a line-based format cannot represent", () => {
    const pem = "-----BEGIN KEY-----\nabc\ndef\n-----END KEY-----\n";
    expect(renderEnvArgs({ PEM: pem })).toEqual({
      args: ["--env", "PEM"],
      env: { PEM: pem },
    });
    const awkward = {
      QUOTED: '"quoted"',
      DOLLAR: "$HOME and ${OTHER}",
      HASH: "value # not a comment",
      EQUALS: "a=b=c",
      SPACED: "  leading and trailing  ",
      UNICODE: "café 🚀",
      EMPTY: "",
    };
    const rendered = renderEnvArgs(awkward);
    expect(rendered.env).toEqual(awkward);
    expect(rendered.args).not.toContain("a=b=c");
  });

  it("refuses a key that is not an identifier", () => {
    expect(() => renderEnvArgs({ "not-a-key": "x" })).toThrow(RunError);
  });

  // The child env is merged over the agent's, so this would point the build at
  // another daemon.
  it("refuses a key that would reconfigure the docker client", () => {
    expect(() => renderEnvArgs({ DOCKER_HOST: "tcp://evil:2375" })).toThrow(
      /reconfigure the docker client/,
    );
  });
});

describe("healthUrl", () => {
  it("targets loopback and tolerates a path without a slash", () => {
    expect(healthUrl(24_817, "/healthz")).toBe(
      "http://127.0.0.1:24817/healthz",
    );
    expect(healthUrl(24_817, "healthz")).toBe("http://127.0.0.1:24817/healthz");
  });
});

describe("resolveContainerPort", () => {
  const base = {
    log: new BuildLog(
      { path: join(".", "unused.log") },
      {
        write: () => {},
        end: async () => {},
      },
    ),
    imageTag: "forge/app:1",
    signal: new AbortController().signal,
  };

  it("prefers an explicitly pinned port", async () => {
    const exec = fakeExec();
    expect(
      await resolveContainerPort({
        ...base,
        builder: "dockerfile",
        exec: exec.exec,
        request: deploymentRequest({ runtime: { containerPort: 8080 } }),
      }),
    ).toBe(8080);
    expect(exec.calls).toHaveLength(0);
  });

  it("takes the lowest exposed TCP port", async () => {
    const exec = fakeExec(() => ({
      stdout: '{"9000/tcp":{},"8080/tcp":{},"53/udp":{}}',
    }));
    expect(
      await resolveContainerPort({
        ...base,
        builder: "dockerfile",
        exec: exec.exec,
        request: deploymentRequest(),
      }),
    ).toBe(8080);
  });

  it("falls back to 3000 when the image exposes nothing", async () => {
    const exec = fakeExec(() => ({ stdout: "null" }));
    expect(
      await resolveContainerPort({
        ...base,
        builder: "dockerfile",
        exec: exec.exec,
        request: deploymentRequest(),
      }),
    ).toBe(3_000);
  });

  it("does not inspect a nixpacks image, which is built with PORT set", async () => {
    const exec = fakeExec();
    expect(
      await resolveContainerPort({
        ...base,
        builder: "nixpacks",
        exec: exec.exec,
        request: deploymentRequest(),
      }),
    ).toBe(3_000);
    expect(exec.calls).toHaveLength(0);
  });
});

describe("runDeployment", () => {
  function deploy(
    dir: string,
    options: {
      healthStatuses?: (number | null)[];
      overrides?: Parameters<typeof deploymentRequest>[0];
    } = {},
  ) {
    const statuses = [...(options.healthStatuses ?? [200])];
    const request = deploymentRequest(options.overrides);
    const exec = fakeExec((call) => {
      if (call.command.includes("run")) return { stdout: "container-abc\n" };
      if (call.command.some((part) => part.includes("{{.State.Running}}"))) {
        return { stdout: "true false 0\n" };
      }
      return undefined;
    });
    const log = new BuildLog({ path: join(dir, "run.log") });
    const routes = recordingRoutes();
    const phases: string[] = [];
    let clock = 0;

    const promise = runDeployment({
      request,
      builder: "dockerfile",
      imageTag: "forge/app:1",
      port: 24_817,
      log,
      signal: new AbortController().signal,
      exec: exec.exec,
      routes,
      network: "forge-apps",
      env: { DATABASE_URL: "postgres://x" },
      healthProbe: async () => statuses.shift() ?? null,
      healthPollMs: 1,
      sleep: async () => {
        clock += 2_000;
      },
      now: () => clock,
      onPhase: async (phase) => {
        phases.push(phase);
      },
    });
    return {
      promise,
      request,
      exec,
      log,
      routes,
      phases,
    };
  }

  it("starts, gates and routes", async () => {
    await withTempDir(async (dir) => {
      const { promise, exec, routes, phases, request } = deploy(dir);
      const outcome = await promise;

      expect(outcome.containerId).toBe("container-abc");
      expect(phases).toEqual(["starting", "health-check", "routing"]);
      expect(routes.published).toEqual([`${request.hostname}=24817`]);

      const run = exec.find("docker run")?.command ?? [];
      expect(run).toContain("--publish");
      expect(run).toContain("127.0.0.1:24817:3000");
      expect(run).toContain(`forge.deployment=${request.deploymentId}`);
      expect(run).toContain(`forge.target=${request.targetId}`);
      expect(run).toContain("no-new-privileges");
      expect(
        run.slice(run.indexOf("--memory"), run.indexOf("--memory") + 2),
      ).toEqual(["--memory", `${request.runtime.memoryLimitMb}m`]);
      expect(
        run.slice(
          run.indexOf("--memory-reservation"),
          run.indexOf("--memory-reservation") + 2,
        ),
      ).toEqual([
        "--memory-reservation",
        `${request.runtime.memoryReservationMb}m`,
      ]);
      expect(run).toContain("--oom-score-adj");
    });
  });

  it("keeps env values out of argv and passes them through the child env", async () => {
    await withTempDir(async (dir) => {
      const { promise, exec } = deploy(dir);
      await promise;
      const call = exec.find("docker run");
      const run = call?.command ?? [];
      expect(run).not.toContain("--env-file");
      expect(run).toContain("DATABASE_URL");
      expect(run.join(" ")).not.toContain("postgres://x");
      expect(call?.env).toMatchObject({ DATABASE_URL: "postgres://x" });
      // Last --env wins in docker, so PORT has to come after the deployment's
      // own variables or an app is told to listen on the wrong one.
      expect(run.lastIndexOf("PORT=3000")).toBeGreaterThan(
        run.indexOf("DATABASE_URL"),
      );
    });
  });

  it("accepts any status under 500", async () => {
    await withTempDir(async (dir) => {
      const { promise, routes } = deploy(dir, { healthStatuses: [404] });
      await promise;
      expect(routes.published).toHaveLength(1);
    });
  });

  it("keeps polling past a 5xx", async () => {
    await withTempDir(async (dir) => {
      const { promise, routes } = deploy(dir, {
        healthStatuses: [null, 503, 200],
      });
      await promise;
      expect(routes.published).toHaveLength(1);
    });
  });

  it("removes the new container and publishes no route when the gate fails", async () => {
    await withTempDir(async (dir) => {
      const { promise, exec, routes, request } = deploy(dir, {
        healthStatuses: [],
      });
      await expect(promise).rejects.toThrow(/Health check/);
      expect(routes.published).toEqual([]);
      const name = containerNameFor(request.deploymentId);
      const removals = exec.calls.filter((call) =>
        call.command.join(" ").includes(`rm --force ${name}`),
      );
      // One before the run to clear a stale name, one to clean up the failure.
      expect(removals).toHaveLength(2);
      expect(exec.find("docker logs")?.command).toContain("--tail");
    });
  });

  it("gives up early when the container exits", async () => {
    await withTempDir(async (dir) => {
      const request = deploymentRequest();
      const exec = fakeExec((call) => {
        if (call.command.includes("run")) return { stdout: "container-abc\n" };
        if (call.command.some((part) => part.includes("{{.State.Running}}"))) {
          return { stdout: "false false 1\n" };
        }
        return undefined;
      });
      const log = new BuildLog({ path: join(dir, "run.log") });

      await expect(
        runDeployment({
          request,
          builder: "dockerfile",
          imageTag: "forge/app:1",
          port: 24_817,
          log,
          signal: new AbortController().signal,
          exec: exec.exec,
          routes: loopbackOnlyRouteManager(),
          network: "forge-apps",
          healthProbe: async () => null,
          healthPollMs: 1,
          sleep: noSleep,
        }),
      ).rejects.toThrow(/exited before it became healthy/);
    });
  });

  /**
   * A container under `--restart` that crashes on boot spends the health wait
   * flipping between running and restarting, and Docker reports it as running
   * throughout. Treating that as alive burned the target's whole deadline.
   */
  it("treats a container restarting during the health wait as exited and fails fast", async () => {
    await withTempDir(async (dir) => {
      const request = deploymentRequest();
      const restarting: Record<string, string> = {
        Status: "restarting",
        Running: "true",
        Restarting: "true",
        OOMKilled: "false",
        ExitCode: "1",
        Paused: "false",
        Dead: "false",
      };
      const exec = fakeExec((call) => {
        if (call.command.includes("run")) return { stdout: "container-abc\n" };
        const template = call.command.find((part) => part.includes("{{"));
        if (template?.includes(".State") === true) {
          const rendered = template
            .replace(
              /\{\{\s*json\s+\.State\s*\}\}/g,
              JSON.stringify({
                Status: "restarting",
                Running: true,
                Restarting: true,
                OOMKilled: false,
                ExitCode: 1,
              }),
            )
            .replace(
              /\{\{\s*\.State\.(\w+)\s*\}\}/g,
              (_match, key: string) => restarting[key] ?? "",
            );
          return { stdout: `${rendered}\n` };
        }
        return undefined;
      });
      const log = new BuildLog({ path: join(dir, "run.log") });
      let probes = 0;
      let clock = 0;

      await expect(
        runDeployment({
          request: { ...request, timeouts: { healthMs: 600_000 } },
          builder: "dockerfile",
          imageTag: "forge/app:1",
          port: 24_817,
          log,
          signal: new AbortController().signal,
          exec: exec.exec,
          routes: loopbackOnlyRouteManager(),
          network: "forge-apps",
          healthProbe: async () => {
            probes += 1;
            return null;
          },
          healthPollMs: 1_000,
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
        }),
      ).rejects.toThrow(/exited/);
      // Far inside the ten-minute deadline: a few polls at most, not 600.
      expect(probes).toBeLessThanOrEqual(3);
      expect(clock).toBeLessThan(10_000);
    });
  });

  it("names the memory ceiling when the cgroup killed the container", async () => {
    await withTempDir(async (dir) => {
      // An OOM kill is a SIGKILL and exit 137, indistinguishable from any other
      // hard stop unless State.OOMKilled is read — and the application logs are
      // empty, because the process was never told anything.
      const request = deploymentRequest();
      const exec = fakeExec((call) => {
        if (call.command.includes("run")) return { stdout: "container-abc\n" };
        if (call.command.some((part) => part.includes("{{.State.Running}}"))) {
          return { stdout: "false true 137\n" };
        }
        return undefined;
      });
      const log = new BuildLog({ path: join(dir, "run.log") });

      await expect(
        runDeployment({
          request,
          builder: "dockerfile",
          imageTag: "forge/app:1",
          port: 24_817,
          log,
          signal: new AbortController().signal,
          exec: exec.exec,
          routes: loopbackOnlyRouteManager(),
          network: "forge-apps",
          healthProbe: async () => null,
          healthPollMs: 1,
          sleep: noSleep,
        }),
      ).rejects.toThrow(/memory ceiling/);
    });
  });

  it("passes startCommand as a run-time override only on the dockerfile path", async () => {
    await withTempDir(async (dir) => {
      const { promise, exec } = deploy(dir, {
        overrides: { build: { startCommand: "bun start" } },
      });
      await promise;
      expect(exec.find("docker run")?.command).toContain("bun start");
    });
  });
});

describe("applyDeploymentEnv", () => {
  function apply(
    options: {
      healthStatuses?: (number | null)[];
      running?: boolean;
      missing?: boolean;
      responder?: ExecResponder;
    } = {},
  ) {
    const statuses = [...(options.healthStatuses ?? [200])];
    const request = deploymentRequest();
    const notes: string[] = [];
    let clock = 0;
    const exec = fakeExec((call) => {
      const line = call.command.join(" ");
      const override = options.responder?.(call);
      if (override !== undefined) return override;
      if (line.includes("{{json .Config.Image}}")) {
        return options.missing
          ? { exitCode: 1 }
          : {
              stdout:
                '"forge/app:abc1234-dep"\t["sh","-c","bun start"]\t{"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"24817"}]}\n',
            };
      }
      if (call.command.includes("run")) return { stdout: "container-new\n" };
      if (line.includes("{{.State.Running}}")) {
        return {
          stdout:
            options.running === false ? "false false 1\n" : "true false 0\n",
        };
      }
      return undefined;
    });
    return {
      request,
      exec,
      notes,
      promise: applyDeploymentEnv({
        request,
        port: 24_817,
        network: "forge-apps",
        env: { DATABASE_URL: "postgres://new" },
        exec: exec.exec,
        healthProbe: async () => statuses.shift() ?? null,
        healthPollMs: 1,
        sleep: async () => {
          clock += 2_000;
        },
        now: () => clock,
        note: (message) => notes.push(message),
      }),
    };
  }

  it("recreates the container with the new env and removes the old one", async () => {
    const { promise, exec, request } = apply();
    const result = await promise;

    expect(result).toMatchObject({
      recreated: true,
      containerId: "container-new",
      healthy: true,
      rolledBack: false,
      error: null,
    });

    const name = containerNameFor(request.deploymentId);
    // Renamed aside, then stopped, before anything is created.
    expect(exec.commands).toContain(`docker rename ${name} ${name}-prev`);
    expect(exec.commands).toContain(`docker stop --time 10 ${name}-prev`);
    const call = exec.find("docker run");
    const run = call?.command ?? [];
    expect(run).toContain("DATABASE_URL");
    expect(run.join(" ")).not.toContain("postgres://new");
    expect(call?.env).toMatchObject({ DATABASE_URL: "postgres://new" });
    expect(run).toContain(`--name`);
    expect(run).toContain(name);
    // Same published port, so the Caddy route still points at it.
    expect(run).toContain("127.0.0.1:24817:3000");
    expect(exec.commands).toContain(`docker rm --force ${name}-prev`);
  });

  it("keeps the identical runtime flags as a first deploy", async () => {
    const { promise, exec, request } = apply();
    await promise;
    const run = exec.find("docker run")?.command ?? [];
    expect(run).toContain("--restart");
    expect(run).toContain("unless-stopped");
    expect(run).toContain("no-new-privileges");
    expect(run).toContain(`forge.deployment=${request.deploymentId}`);
    expect(run).toContain(`forge.kind=${request.kind}`);
    expect(
      run.slice(run.indexOf("--memory"), run.indexOf("--memory") + 2),
    ).toEqual(["--memory", `${request.runtime.memoryLimitMb}m`]);
  });

  it("restores the previous container when the replacement never answers", async () => {
    const { promise, exec, request } = apply({
      healthStatuses: [null],
      running: false,
    });
    const result = await promise;
    const name = containerNameFor(request.deploymentId);

    expect(result.recreated).toBe(false);
    expect(result.healthy).toBe(false);
    expect(result.rolledBack).toBe(true);
    expect(result.error).toMatch(/previous container was restored/);
    expect(exec.commands).toContain(`docker rm --force ${name}`);
    expect(exec.commands).toContain(`docker rename ${name}-prev ${name}`);
    expect(exec.commands).toContain(`docker start ${name}`);
    // The old container must survive a failed apply. The only `rm` of the
    // aside name is the leftover sweep that runs before the rename.
    const removals = exec.commands.filter(
      (command) => command === `docker rm --force ${name}-prev`,
    );
    expect(removals).toHaveLength(1);
    expect(
      exec.commands.indexOf(`docker rm --force ${name}-prev`),
    ).toBeLessThan(exec.commands.indexOf(`docker rename ${name} ${name}-prev`));
  });

  // A container was proved to exist by the inspect, so a rename failure is a real
  // fault. Continuing would build the replacement with no rollback available.
  it("refuses without touching anything when the container cannot be set aside", async () => {
    const { promise, exec, request } = apply({
      responder: (call) =>
        call.command.join(" ").startsWith("docker rename")
          ? { exitCode: 1, stderr: "name already in use\n" }
          : undefined,
    });
    const result = await promise;
    const name = containerNameFor(request.deploymentId);

    expect(result.recreated).toBe(false);
    expect(result.rolledBack).toBe(false);
    expect(result.error).toBe("name already in use");
    expect(exec.find("docker run")).toBeUndefined();
    expect(exec.commands).not.toContain(`docker stop --time 10 ${name}-prev`);
  });

  it("reports honestly when the rollback itself fails", async () => {
    const { promise, request } = apply({
      healthStatuses: [null],
      running: false,
      responder: (call) => {
        const line = call.command.join(" ");
        if (line.startsWith("docker rename") && line.endsWith("-prev")) {
          return undefined;
        }
        if (line.startsWith("docker rename")) return { exitCode: 1 };
        return undefined;
      },
    });
    const result = await promise;
    expect(request.deploymentId).toBeTruthy();
    expect(result.rolledBack).toBe(false);
    expect(result.error).toMatch(/could not be restored/);
  });

  it("reuses the image and start command the container was created with", async () => {
    const { promise, exec } = apply();
    await promise;
    const run = exec.find("docker run")?.command ?? [];
    // Not the request's builder guess — the checkout that decided it is long
    // gone by the time anyone edits a variable.
    expect(run).toContain("forge/app:abc1234-dep");
    expect(run.slice(-3)).toEqual(["sh", "-c", "bun start"]);
    expect(run).toContain("127.0.0.1:24817:3000");
  });

  it("refuses when there is no container to recreate", async () => {
    const { promise, exec } = apply({ missing: true });
    const result = await promise;

    expect(result.recreated).toBe(false);
    expect(result.error).toMatch(/redeploy it instead/);
    // Nothing may be touched when the spec could not be read.
    expect(exec.find("docker run")).toBeUndefined();
    expect(exec.find("docker rename")).toBeUndefined();
  });

  it("clears a leftover -prev before renaming, so a retry is not stranded", async () => {
    const { promise, exec, request } = apply();
    await promise;
    const name = containerNameFor(request.deploymentId);
    expect(
      exec.commands.indexOf(`docker rm --force ${name}-prev`),
    ).toBeLessThan(exec.commands.indexOf(`docker rename ${name} ${name}-prev`));
  });
});

describe("teardownDeployment", () => {
  function withdrawer(): RouteManager & { withdrawn: string[] } {
    const withdrawn: string[] = [];
    return {
      withdrawn,
      publish: async () => {},
      withdraw: async (deploymentId) => {
        withdrawn.push(deploymentId);
      },
    };
  }

  it("drops the route before removing the container", async () => {
    const order: string[] = [];
    const routes = withdrawer();
    const exec = fakeExec((call) => {
      order.push(call.command.slice(0, 2).join(" "));
      if (call.command.includes("{{.Config.Image}}")) {
        return { stdout: "forge/app:abc1234-dep\n" };
      }
      return undefined;
    });
    const ports = new PortAllocator({ probe: async () => false });
    ports.reserve(24_817, "dep-1");

    const result = await teardownDeployment({
      deploymentId: "dep-1",
      exec: exec.exec,
      routes: {
        publish: routes.publish,
        withdraw: async (id) => {
          order.push("withdraw");
          await routes.withdraw(id);
        },
      },
      ports,
    });

    expect(order[0]).toBe("withdraw");
    expect(routes.withdrawn).toEqual(["dep-1"]);
    expect(result).toEqual({
      containerRemoved: true,
      imageRemoved: "forge/app:abc1234-dep",
    });
    expect(ports.reservations().size).toBe(0);
  });

  it("never deletes the moving tag that holds the build cache", async () => {
    const exec = fakeExec((call) =>
      call.command.includes("{{.Config.Image}}")
        ? { stdout: "forge/app:latest\n" }
        : undefined,
    );
    const result = await teardownDeployment({
      deploymentId: "dep-1",
      exec: exec.exec,
      routes: withdrawer(),
    });
    expect(result.imageRemoved).toBeNull();
    expect(
      exec.commands.some((command) => command.startsWith("docker rmi")),
    ).toBe(false);
  });

  it("succeeds on a deployment that never had a container", async () => {
    const exec = fakeExec(() => ({ exitCode: 1, stderr: "No such object" }));
    const result = await teardownDeployment({
      deploymentId: "dep-1",
      exec: exec.exec,
      routes: withdrawer(),
    });
    expect(result).toEqual({ containerRemoved: false, imageRemoved: null });
  });

  it("tolerates an image another container still uses", async () => {
    const exec = fakeExec((call) => {
      if (call.command.includes("{{.Config.Image}}")) {
        return { stdout: "forge/app:abc1234-dep\n" };
      }
      if (call.command[1] === "rmi") {
        return {
          exitCode: 1,
          stderr: "image is being used by running container",
        };
      }
      return undefined;
    });
    const result = await teardownDeployment({
      deploymentId: "dep-1",
      exec: exec.exec,
      routes: withdrawer(),
    });
    expect(result).toEqual({ containerRemoved: true, imageRemoved: null });
  });
});

describe("reapSuperseded", () => {
  function log(): BuildLog {
    return new BuildLog(
      { path: "unused" },
      { write: () => {}, end: async () => {} },
    );
  }

  it("stops every superseded production container but the new one", async () => {
    const exec = fakeExec((call) =>
      call.command.includes("ps")
        ? { stdout: "cid-old\tdep-old\ncid-new\tdep-new\n" }
        : undefined,
    );
    const reaped = await reapSuperseded({
      exec: exec.exec,
      log: log(),
      targetId: "target-1",
      kind: "production",
      keepDeploymentId: "dep-new",
      drainMs: 10_000,
      sleep: noSleep,
    });

    expect(reaped).toEqual([
      { containerId: "cid-old", deploymentId: "dep-old" },
    ]);
    expect(exec.find("docker stop")?.command).toContain("cid-old");
    expect(exec.commands.some((command) => command.includes("cid-new"))).toBe(
      false,
    );
  });

  it("leaves previews alone", async () => {
    const exec = fakeExec(() => ({ stdout: "cid-old\tdep-old\n" }));
    expect(
      await reapSuperseded({
        exec: exec.exec,
        log: log(),
        targetId: "target-1",
        kind: "preview",
        keepDeploymentId: "dep-new",
        drainMs: 0,
        sleep: noSleep,
      }),
    ).toEqual([]);
    expect(exec.calls).toHaveLength(0);
  });

  it("drains before stopping anything", async () => {
    const order: string[] = [];
    const exec = fakeExec((call) => {
      order.push(call.command[1] ?? "");
      return call.command.includes("ps")
        ? { stdout: "cid-old\tdep-old\n" }
        : undefined;
    });
    await reapSuperseded({
      exec: exec.exec,
      log: log(),
      targetId: "target-1",
      kind: "production",
      keepDeploymentId: "dep-new",
      drainMs: 10_000,
      sleep: async () => {
        order.push("drain");
      },
    });
    expect(order).toEqual(["ps", "drain", "stop", "rm"]);
  });

  it("leaves the old container running when it cannot list", async () => {
    const exec = fakeExec(() => ({ exitCode: 1, stderr: "daemon down" }));
    expect(
      await reapSuperseded({
        exec: exec.exec,
        log: log(),
        targetId: "target-1",
        kind: "production",
        keepDeploymentId: "dep-new",
        drainMs: 0,
        sleep: noSleep,
      }),
    ).toEqual([]);
  });
});

describe("reapSuperseded with a route handover", () => {
  const TARGET = "target-1";

  function container(
    deploymentId: string,
    overrides: Partial<FakeContainer> = {},
  ): FakeContainer {
    return {
      id: `cid-${deploymentId}`,
      deploymentId,
      targetId: TARGET,
      kind: "production",
      port: 1000,
      running: true,
      ...overrides,
    };
  }

  function world(
    options: {
      containers?: readonly FakeContainer[];
      kind?: string;
      before?: NonNullable<Parameters<typeof fakeDocker>[1]>["before"];
      fail?: Partial<Record<"handover" | "revert" | "withdraw", string>>;
      onDrain?: (controller: AbortController) => void;
      onStop?: (controller: AbortController) => void;
    } = {},
  ) {
    const events: string[] = [];
    const settled: string[][] = [];
    const lockHeld: Record<string, boolean> = {};
    const controller = new AbortController();
    let held = false;
    const note = (event: string) => {
      events.push(event);
      lockHeld[event] = held;
    };
    const failing = (step: "handover" | "revert" | "withdraw") => {
      const message = options.fail?.[step];
      if (message !== undefined) throw new Error(message);
    };
    const docker = fakeDocker(
      options.containers ?? [container("dep-old"), container("dep-new")],
      {
        before: options.before,
        after: (verb, target) => {
          note(`${verb}:${target?.deploymentId}`);
          if (verb === "stop") options.onStop?.(controller);
        },
      },
    );
    const routes: RouteManager = {
      publish: async () => {
        note("publish");
      },
      withdraw: async (deploymentId) => {
        note(`withdraw:${deploymentId}`);
        failing("withdraw");
      },
      handover: async (successorId, predecessorIds) => {
        note(`handover:${successorId}<-${[...predecessorIds].sort().join()}`);
        failing("handover");
        return {
          hostnames: ["app.denizlg24.com"],
          settle: (retiredIds) => {
            settled.push([...retiredIds].sort());
          },
          revert: async () => {
            note("revert");
            failing("revert");
          },
        };
      },
    };
    const log = new BuildLog(
      { path: "unused" },
      { write: () => {}, end: async () => {} },
    );
    const reap = () =>
      reapSuperseded({
        exec: docker.exec,
        log,
        targetId: TARGET,
        kind: options.kind ?? "production",
        keepDeploymentId: "dep-new",
        drainMs: 10_000,
        signal: controller.signal,
        routes,
        // Like the host mutation lock, it cannot be taken by a cancelled run.
        lock: async (operation) => {
          controller.signal.throwIfAborted();
          held = true;
          try {
            return await operation();
          } finally {
            held = false;
          }
        },
        restoreLock: async (operation) => {
          held = true;
          try {
            return await operation();
          } finally {
            held = false;
          }
        },
        sleep: async () => {
          note("drain");
          options.onDrain?.(controller);
        },
      });
    return { reap, events, settled, lockHeld, docker, log };
  }

  it("hands the names over, drains, then stops and removes the old container", async () => {
    const { reap, events, settled } = world();

    expect(await reap()).toEqual([
      { containerId: "cid-dep-old", deploymentId: "dep-old" },
    ]);
    expect(events).toEqual([
      "handover:dep-new<-dep-old",
      "drain",
      "stop:dep-old",
      "rm:dep-old",
    ]);
    expect(settled).toEqual([["dep-old"]]);
  });

  it("holds the lock for the handover and the stop but not for the drain", async () => {
    const { reap, lockHeld } = world();
    await reap();
    expect(lockHeld).toEqual({
      "handover:dep-new<-dep-old": true,
      drain: false,
      "stop:dep-old": true,
      "rm:dep-old": true,
    });
  });

  it("hands over from every running predecessor at once", async () => {
    const { reap, events, settled, docker } = world({
      containers: [
        container("dep-older"),
        container("dep-old"),
        container("dep-new"),
      ],
    });
    await reap();

    expect(events.filter((event) => event.startsWith("handover"))).toEqual([
      "handover:dep-new<-dep-old,dep-older",
    ]);
    expect(settled).toEqual([["dep-old", "dep-older"]]);
    expect(docker.running()).toEqual(["dep-new"]);
  });

  it.each([
    { name: "nothing else is running", containers: [container("dep-new")] },
    {
      name: "the other production container is stopped",
      containers: [
        container("dep-old", { running: false }),
        container("dep-new"),
      ],
    },
    {
      name: "the other production container is another target's",
      containers: [
        container("dep-old", { targetId: "target-2" }),
        container("dep-new"),
      ],
    },
    {
      name: "the target's other container is a preview",
      containers: [
        container("dep-old", { kind: "preview" }),
        container("dep-new"),
      ],
    },
  ])("does not hand over when $name", async ({ containers }) => {
    const { reap, events } = world({ containers });
    expect(await reap()).toEqual([]);
    expect(events.filter((event) => event.startsWith("handover"))).toEqual([]);
  });

  it.each(["preview", "environment"])(
    "does not hand over for a %s deployment",
    async (kind) => {
      const { reap, events, docker } = world({ kind });
      expect(await reap()).toEqual([]);
      expect(events).toEqual([]);
      expect(docker.running()).toEqual(["dep-new", "dep-old"]);
    },
  );

  it("removes the new deployment and leaves the old one when the handover fails", async () => {
    const { reap, events, docker } = world({
      fail: { handover: "caddy said no" },
    });

    await expect(reap()).rejects.toThrow("caddy said no");

    expect(events).toEqual([
      "handover:dep-new<-dep-old",
      "withdraw:dep-new",
      "rm:dep-new",
    ]);
    expect(docker.running()).toEqual(["dep-old"]);
  });

  it("restores the routes before removing the new container when the drain fails", async () => {
    const { reap, events, docker } = world({
      onDrain: () => {
        throw new Error("drain exploded");
      },
    });

    await expect(reap()).rejects.toThrow("drain exploded");

    expect(events).toEqual([
      "handover:dep-new<-dep-old",
      "drain",
      "revert",
      "withdraw:dep-new",
      "rm:dep-new",
    ]);
    expect(docker.running()).toEqual(["dep-old"]);
  });

  it("undoes everything when it is cancelled during the drain", async () => {
    const { reap, events, docker, lockHeld } = world({
      onDrain: (controller) => controller.abort(new Error("cancelled")),
    });

    await expect(reap()).rejects.toThrow();

    expect(events).toEqual([
      "handover:dep-new<-dep-old",
      "drain",
      "revert",
      "withdraw:dep-new",
      "rm:dep-new",
    ]);
    expect(lockHeld.revert).toBe(true);
    expect(docker.running()).toEqual(["dep-old"]);
  });

  it.each(["revert", "withdraw"] as const)(
    "keeps the new container and the original error when the %s fails",
    async (step) => {
      const { reap, docker } = world({
        fail: { [step]: "undo exploded" },
        onDrain: () => {
          throw new Error("drain exploded");
        },
      });

      await expect(reap()).rejects.toThrow("drain exploded");
      expect(docker.running()).toEqual(["dep-new", "dep-old"]);
    },
  );

  it("keeps the new container and the handover's error when the withdraw after it fails", async () => {
    const { reap, docker } = world({
      fail: { handover: "caddy said no", withdraw: "undo exploded" },
    });

    await expect(reap()).rejects.toThrow("caddy said no");
    expect(docker.running()).toEqual(["dep-new", "dep-old"]);
  });

  it("logs a failure to remove a stopped container and carries on", async () => {
    const { reap, events, settled, docker, log } = world({
      before: (verb, target) => {
        if (verb === "rm" && target?.deploymentId === "dep-old") {
          throw new Error("rm exploded");
        }
        return undefined;
      },
    });

    await reap();

    expect(log.text).toContain("rm exploded");
    expect(events).not.toContain("revert");
    expect(docker.running()).toEqual(["dep-new"]);
    // Stopped is as good as gone: its names must not go back to it.
    expect(settled).toEqual([["dep-old"]]);
  });

  it("logs an error on a later container once one has been stopped", async () => {
    let stops = 0;
    const { reap, events, docker, log } = world({
      containers: [
        container("dep-old"),
        container("dep-older"),
        container("dep-new"),
      ],
      before: (verb) => {
        if (verb !== "stop") return undefined;
        stops += 1;
        if (stops === 2) throw new Error("daemon vanished");
        return undefined;
      },
    });

    await reap();

    expect(log.text).toContain("daemon vanished");
    expect(events).not.toContain("revert");
    expect(docker.running()).toContain("dep-new");
  });

  it("does not undo anything when it is cancelled after a stop", async () => {
    const { reap, events, settled, docker } = world({
      onStop: (controller) => controller.abort(new Error("cancelled")),
    });

    await reap();

    expect(events).not.toContain("revert");
    expect(events).not.toContain("withdraw:dep-new");
    expect(docker.running()).toEqual(["dep-new"]);
    expect(settled).toEqual([["dep-old"]]);
  });

  it.each([
    { order: "first", containers: ["dep-stuck", "dep-old", "dep-new"] },
    { order: "last", containers: ["dep-old", "dep-stuck", "dep-new"] },
  ])(
    "releases only the predecessor that would not stop when it is $order",
    async ({ containers }) => {
      const { reap, settled, docker, events } = world({
        containers: containers.map((id) => container(id)),
        before: (verb, target) =>
          verb === "stop" && target?.deploymentId === "dep-stuck"
            ? { exitCode: 1, stderr: "cannot stop" }
            : undefined,
      });

      expect(await reap()).toEqual([
        { containerId: "cid-dep-old", deploymentId: "dep-old" },
      ]);
      expect(settled).toEqual([["dep-old"]]);
      expect(events).not.toContain("revert");
      // Released, so it may be given names again: it has to still be there.
      expect(docker.running()).toEqual(["dep-new", "dep-stuck"]);
    },
  );

  it("does not fail when the only predecessor would not stop", async () => {
    const { reap, settled, docker } = world({
      before: (verb) =>
        verb === "stop" ? { exitCode: 1, stderr: "cannot stop" } : undefined,
    });

    expect(await reap()).toEqual([]);
    expect(settled).toEqual([[]]);
    expect(docker.running()).toEqual(["dep-new", "dep-old"]);
  });
});

describe("reapSuperseded for a private service without routes", () => {
  type ReapOptions = Parameters<typeof reapSuperseded>[0];
  type Hooks = NonNullable<Parameters<typeof fakeDocker>[1]>;

  const TARGET = "target-1";

  function container(deploymentId: string): FakeContainer {
    return {
      id: `cid-${deploymentId}`,
      deploymentId,
      targetId: TARGET,
      kind: "production",
      port: 1000,
      running: true,
    };
  }

  function world(
    options: {
      containers?: readonly string[];
      before?: Hooks["before"];
      after?: Hooks["after"];
      overrides?: Pick<
        ReapOptions,
        "lock" | "restoreLock" | "signal" | "sleep"
      >;
    } = {},
  ) {
    const docker = fakeDocker(
      (options.containers ?? ["dep-old", "dep-new"]).map(container),
      { before: options.before, after: options.after },
    );
    const reap = () =>
      reapSuperseded({
        // A real removal takes a while, so one nobody waits for is still
        // pending when the promise settles.
        exec: async (command) => {
          if (command.command[1] === "rm") await Bun.sleep(5);
          return docker.exec(command);
        },
        log: new BuildLog(
          { path: "unused" },
          { write: () => {}, end: async () => {} },
        ),
        targetId: TARGET,
        kind: "production",
        keepDeploymentId: "dep-new",
        drainMs: 10_000,
        sleep: noSleep,
        ...options.overrides,
      });
    const stopsAndRemovalsOf = (deploymentId: string) =>
      docker.calls
        .filter(({ command }) => /^(stop|rm|kill)$/.test(command[1] ?? ""))
        .filter(({ command }) =>
          command.some((part) => part.endsWith(deploymentId)),
        );
    const existing = () =>
      docker.containers.map(({ deploymentId }) => deploymentId).sort();
    return { reap, docker, existing, stopsAndRemovalsOf };
  }

  const rejectingLock = (error: Error) => async (): Promise<never> => {
    throw error;
  };

  it("removes the new container before rejecting when the lock cannot be taken", async () => {
    const refused = new Error("lock refused");
    const { reap, docker, existing, stopsAndRemovalsOf } = world({
      containers: ["dep-older", "dep-old", "dep-new"],
      overrides: {
        lock: rejectingLock(refused),
        restoreLock: (operation) => operation(),
      },
    });

    await expect(reap()).rejects.toBe(refused);

    expect(existing()).toEqual(["dep-old", "dep-older"]);
    expect(docker.running()).toEqual(["dep-old", "dep-older"]);
    expect(stopsAndRemovalsOf("dep-old")).toEqual([]);
    expect(stopsAndRemovalsOf("dep-older")).toEqual([]);
  });

  it("removes the new container under the restore lock", async () => {
    let restoring = false;
    const removedWhileRestoring: boolean[] = [];
    const { reap } = world({
      after: (verb, target) => {
        if (verb === "rm" && target?.deploymentId === "dep-new") {
          removedWhileRestoring.push(restoring);
        }
      },
      overrides: {
        lock: rejectingLock(new Error("lock refused")),
        restoreLock: async (operation) => {
          restoring = true;
          try {
            return await operation();
          } finally {
            restoring = false;
          }
        },
      },
    });

    await expect(reap()).rejects.toThrow("lock refused");
    expect(removedWhileRestoring).toEqual([true]);
  });

  it("removes the new container without a restore lock when the lock was refused once", async () => {
    const refused = new Error("lock refused");
    let attempts = 0;
    const { reap, existing, stopsAndRemovalsOf } = world({
      overrides: {
        lock: async (operation) => {
          attempts += 1;
          if (attempts === 1) throw refused;
          return operation();
        },
      },
    });

    await expect(reap()).rejects.toBe(refused);
    expect(existing()).toEqual(["dep-old"]);
    expect(stopsAndRemovalsOf("dep-old")).toEqual([]);
  });

  it("removes the new container when the lock refuses a reap cancelled during the drain", async () => {
    const cancelled = new Error("cancelled");
    const controller = new AbortController();
    const { reap, existing, docker, stopsAndRemovalsOf } = world({
      overrides: {
        signal: controller.signal,
        sleep: async () => controller.abort(cancelled),
        lock: async (operation) => {
          controller.signal.throwIfAborted();
          return operation();
        },
        restoreLock: (operation) => operation(),
      },
    });

    await expect(reap()).rejects.toBe(cancelled);
    expect(existing()).toEqual(["dep-old"]);
    expect(docker.running()).toEqual(["dep-old"]);
    expect(stopsAndRemovalsOf("dep-old")).toEqual([]);
  });

  it("completes the reap when cancelled during the drain without a lock", async () => {
    const controller = new AbortController();
    const { reap, existing, docker, stopsAndRemovalsOf } = world({
      overrides: {
        signal: controller.signal,
        sleep: async () => controller.abort(new Error("cancelled")),
      },
    });

    expect(await reap()).toEqual([
      { containerId: "cid-dep-old", deploymentId: "dep-old" },
    ]);
    expect(existing()).toEqual(["dep-new"]);
    expect(docker.running()).toEqual(["dep-new"]);
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });

  it("completes the reap when cancelled after the lock admitted it", async () => {
    const controller = new AbortController();
    const { reap, existing, docker, stopsAndRemovalsOf } = world({
      overrides: {
        signal: controller.signal,
        lock: async (operation) => {
          controller.signal.throwIfAborted();
          controller.abort(new Error("cancelled"));
          return operation();
        },
        restoreLock: (operation) => operation(),
      },
    });

    expect(await reap()).toEqual([
      { containerId: "cid-dep-old", deploymentId: "dep-old" },
    ]);
    expect(existing()).toEqual(["dep-new"]);
    expect(docker.running()).toEqual(["dep-new"]);
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });

  it("removes the new container when the first stop blows up", async () => {
    const vanished = new Error("daemon vanished");
    const { reap, docker, existing } = world({
      before: (verb, target) => {
        if (verb === "stop" && target?.deploymentId === "dep-old") {
          throw vanished;
        }
        return undefined;
      },
    });

    await expect(reap()).rejects.toBe(vanished);
    expect(existing()).toEqual(["dep-old"]);
    expect(docker.running()).toEqual(["dep-old"]);
  });

  it("reports the original error when the restore lock is refused too", async () => {
    const refused = new Error("lock refused");
    const { reap, docker, stopsAndRemovalsOf } = world({
      overrides: {
        lock: rejectingLock(refused),
        restoreLock: rejectingLock(new Error("restore refused")),
      },
    });

    await expect(reap()).rejects.toBe(refused);
    expect(docker.running()).toContain("dep-old");
    expect(stopsAndRemovalsOf("dep-old")).toEqual([]);
  });

  it("reports the original error when removing the new container fails", async () => {
    const refused = new Error("lock refused");
    const { reap, docker, stopsAndRemovalsOf } = world({
      before: (verb) => {
        if (verb === "rm") throw new Error("rm exploded");
        return undefined;
      },
      overrides: {
        lock: rejectingLock(refused),
        restoreLock: (operation) => operation(),
      },
    });

    await expect(reap()).rejects.toBe(refused);
    expect(docker.running()).toContain("dep-old");
    expect(stopsAndRemovalsOf("dep-old")).toEqual([]);
  });

  it("keeps the new container and returns what was reaped when a later stop fails", async () => {
    const stopping: string[] = [];
    const { reap, docker, stopsAndRemovalsOf } = world({
      containers: ["dep-older", "dep-old", "dep-new"],
      before: (verb, target) => {
        if (verb !== "stop") return undefined;
        stopping.push(target?.deploymentId ?? "");
        if (stopping.length === 2) throw new Error("daemon vanished");
        return undefined;
      },
    });

    const reaped = await reap();

    const [first = "", second = ""] = stopping;
    expect([first, second].sort()).toEqual(["dep-old", "dep-older"]);
    expect(reaped).toEqual([
      { containerId: `cid-${first}`, deploymentId: first },
    ]);
    expect(docker.running()).toEqual(["dep-new", second].sort());
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });

  it("keeps the new container when cancelled after a stop", async () => {
    const controller = new AbortController();
    const { reap, docker, stopsAndRemovalsOf } = world({
      after: (verb) => {
        if (verb === "stop") controller.abort(new Error("cancelled"));
      },
      overrides: { signal: controller.signal },
    });

    await reap();

    expect(docker.running()).toEqual(["dep-new"]);
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });

  it("reaps every superseded container and never touches the new one", async () => {
    const { reap, docker, existing, stopsAndRemovalsOf } = world({
      containers: ["dep-older", "dep-old", "dep-new"],
      overrides: {
        lock: (operation) => operation(),
        restoreLock: (operation) => operation(),
      },
    });

    const reaped = await reap();

    expect(reaped.map(({ deploymentId }) => deploymentId).sort()).toEqual([
      "dep-old",
      "dep-older",
    ]);
    expect(existing()).toEqual(["dep-new"]);
    expect(docker.running()).toEqual(["dep-new"]);
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });

  it("keeps the new container when there is nothing to reap", async () => {
    const { reap, docker, stopsAndRemovalsOf } = world({
      containers: ["dep-new"],
    });

    expect(await reap()).toEqual([]);
    expect(docker.running()).toEqual(["dep-new"]);
    expect(stopsAndRemovalsOf("dep-new")).toEqual([]);
  });
});

describe("container CPU", () => {
  function flag(args: string[], name: string): string | undefined {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args[index + 1];
  }

  it("keeps the platform's two threads out of every ceiling", () => {
    expect(cpuCeiling(10, 12)).toBe(10);
    expect(cpuCeiling(32, 12)).toBe(10);
    expect(cpuCeiling(10, 4)).toBe(2);
    expect(cpuCeiling(0.5, 12)).toBe(0.5);
    expect(cpuCeiling(4, 2)).toBe(1);
  });

  it("weighs production over environments over previews, all in the apps slice", () => {
    const shares = (["production", "environment", "preview"] as const).map(
      (kind) => {
        const { command } = containerCreateArgs({
          request: deploymentRequest({ kind }),
          imageTag: "forge/test:latest",
          port: 40_000,
          containerPort: 3_000,
          network: "forge-apps",
        });
        expect(flag(command, "--cgroup-parent")).toBe(APPS_CGROUP_PARENT);
        return Number(flag(command, "--cpu-shares"));
      },
    );
    expect(shares[0]).toBeGreaterThan(shares[1] ?? 0);
    expect(shares[1]).toBeGreaterThan(shares[2] ?? 0);
  });
});

describe("Stream Relay runtime", () => {
  const request = deploymentRequest({
    projectSlug: "stream-relay",
    kind: "production",
    repository: {
      owner: "denizlg24",
      name: "denizlg24.com",
      ref: "refs/heads/main",
      sha: "0".repeat(40),
    },
    build: { rootDirectory: "apps/stream-relay" },
  });

  it("uses a private alias and a Chromium profile for the production relay only", () => {
    const options = {
      request,
      imageTag: "local-relay",
      port: 24000,
      containerPort: 3012,
      network: "forge-apps",
    };
    const { command } = containerCreateArgs(options);
    expect(command).toContain("--network-alias=stream-relay");
    expect(command).toContain("no-new-privileges");
    expect(command).toContain("seccomp=/etc/forge/chromium-seccomp.json");
    for (const other of [
      { ...request, kind: "preview" as const },
      {
        ...request,
        repository: { ...request.repository, owner: "another-owner" },
      },
      { ...request, build: { ...request.build, rootDirectory: "apps/stream" } },
    ]) {
      const { command } = containerCreateArgs({ ...options, request: other });
      expect(command).not.toContain("--network-alias=stream-relay");
      expect(command).not.toContain("seccomp=/etc/forge/chromium-seccomp.json");
    }
  });
});
