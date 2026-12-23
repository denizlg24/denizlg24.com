import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeploymentStatusUpdate } from "@repo/schemas/cloud";

import { BuildLogStore } from "./build-log";
import { CaddyRouter } from "./caddy";
import {
  deploymentRequest,
  type FakeContainer,
  type FakeExec,
  fakeCaddyAdmin,
  fakeDocker,
  fakeExec,
  withTempDir,
} from "./fixtures";
import { createDeploymentRunner, type PipelineOptions } from "./pipeline";
import { PortAllocator } from "./ports";
import type { RecoveryPushJob } from "./recovery-push";
import { type RouteManager, teardownDeployment } from "./run";

function routeRecorder(): RouteManager & { published: number[] } {
  const published: number[] = [];
  return {
    published,
    publish: async (route) => {
      published.push(route.port);
    },
    withdraw: async () => {},
  };
}

function harness(
  dir: string,
  exec: FakeExec,
  overrides: Partial<PipelineOptions> = {},
) {
  const routes = routeRecorder();
  const ports = new PortAllocator({ probe: async () => false });
  const logs = new BuildLogStore({ root: join(dir, "logs") });
  const scheduled: { job: RecoveryPushJob; logClosed: boolean }[] = [];
  const runner = createDeploymentRunner({
    exec: exec.exec,
    logs,
    ports,
    routes,
    buildRoot: join(dir, "builds"),
    network: "forge-apps",
    buildMemoryLimit: "6144m",
    drainMs: 10_000,
    healthPollMs: 1,
    healthProbe: async () => 200,
    scheduleRecoveryPush: (job) => {
      const live = logs.get(job.request.deploymentId);
      scheduled.push({ job, logClosed: live === null || live.closed });
    },
    sleep: async () => {},
    ...overrides,
  });
  const updates: DeploymentStatusUpdate[] = [];
  const released: DeploymentStatusUpdate[][] = [];
  const context = {
    signal: new AbortController().signal,
    report: async (update: DeploymentStatusUpdate) => {
      updates.push(update);
    },
    // Recording the updates seen at release time is what pins *when* the slot
    // goes back: a snapshot taken after the container started would not.
    releaseBuildSlot: () => {
      released.push([...updates]);
    },
  };
  return { runner, context, updates, released, routes, ports, logs, scheduled };
}

function summary(updates: readonly DeploymentStatusUpdate[]): string[] {
  return updates.map((update) => `${update.status}:${update.phase ?? "-"}`);
}

/**
 * Answers `docker inspect --format` for any template over `.State`, so the
 * fake does not depend on which fields the agent happens to ask for.
 */
function inspectState(
  template: string,
  state: {
    Status: string;
    Running: boolean;
    Restarting: boolean;
    OOMKilled: boolean;
    ExitCode: number;
  },
): string {
  return template
    .replace(/\{\{\s*json\s+\.State\s*\}\}/g, JSON.stringify(state))
    .replace(/\{\{\s*\.State\.(\w+)\s*\}\}/g, (_match, key: string) => {
      switch (key) {
        case "Status":
          return state.Status;
        case "Running":
          return String(state.Running);
        case "Restarting":
          return String(state.Restarting);
        case "OOMKilled":
          return String(state.OOMKilled);
        case "ExitCode":
          return String(state.ExitCode);
        default:
          return "";
      }
    });
}

const RUNNING = {
  Status: "running",
  Running: true,
  Restarting: false,
  OOMKilled: false,
  ExitCode: 0,
};

const EXITED = {
  Status: "exited",
  Running: false,
  Restarting: false,
  OOMKilled: false,
  ExitCode: 1,
};

/** A container that started and then exited, so the health gate fails at once. */
function exitedExec(): FakeExec {
  return fakeExec((call) => {
    if (call.command[0] === "docker" && call.command[1] === "run") {
      return { stdout: "container-abc\n" };
    }
    const template = call.command.find((part) => part.includes("{{.State."));
    if (template !== undefined) {
      return { stdout: `${inspectState(template, EXITED)}\n` };
    }
    if (call.command.includes("ps")) return { stdout: "" };
    return undefined;
  });
}

/** One superseded production container on the target, for the reap. */
function supersedingExec(): FakeExec {
  return fakeExec((call) => {
    if (call.command[0] === "docker" && call.command[1] === "run") {
      return { stdout: "container-new\n" };
    }
    const template = call.command.find((part) => part.includes("{{.State."));
    if (template !== undefined) {
      return { stdout: `${inspectState(template, RUNNING)}\n` };
    }
    if (call.command.includes("{{.Size}}")) return { stdout: "4096\n" };
    if (call.command.includes("ps")) {
      return { stdout: "container-old\tdeployment-old\n" };
    }
    return undefined;
  });
}

function happyExec(): FakeExec {
  return fakeExec((call) => {
    if (call.command[0] === "docker" && call.command[1] === "run") {
      return { stdout: "container-abc\n" };
    }
    if (call.command.includes("{{.State.Running}}"))
      return { stdout: "true\n" };
    if (call.command.includes("{{.Size}}")) return { stdout: "4096\n" };
    if (call.command.includes("ps")) return { stdout: "" };
    return undefined;
  });
}

describe("createDeploymentRunner", () => {
  it("runs clone → build → run → health → route and reports ready while backing up", async () => {
    await withTempDir(async (dir) => {
      const exec = happyExec();
      const { runner, context, updates, routes } = harness(dir, exec);
      const request = deploymentRequest({ kind: "production" });

      const final = await runner(request, context);

      expect(summary(updates)).toEqual([
        "building:cloning",
        "building:building",
        "deploying:starting",
        "deploying:health-check",
        "deploying:routing",
        // The archive is no longer part of the run: the run ends on the
        // report that says the site is serving and the push is outstanding.
        "ready:backing-up",
      ]);
      expect(final.status).toBe("ready");
      expect(final.phase).toBe("backing-up");
      expect(final.containerId).toBe("container-abc");
      expect(final.imageSizeBytes).toBe(4096);
      expect(final.port).toBe(routes.published[0]);
      expect(updates[2]?.imageTag).toStartWith("forge/hello-world:");
      expect(updates[2]?.port).toBe(final.port);
      expect(exec.find("nixpacks build")).toBeDefined();
    });
  });

  it("returns the ready update it reported, with no digest", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, updates } = harness(dir, happyExec());

      const final = await runner(
        deploymentRequest({ kind: "production" }),
        context,
      );

      expect(final).toEqual(updates.at(-1) ?? { status: "failed" });
      expect(final.imageDigest ?? null).toBeNull();
      expect(final.imageTag).toStartWith("forge/hello-world:");
    });
  });

  /**
   * The slot has to go back before the container starts, not after the run
   * finishes — everything past the build is idle waiting, and holding a slot
   * through it is what left the builder parked behind a health probe.
   */
  it("releases the build slot once the image exists", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, released } = harness(dir, happyExec());

      await runner(deploymentRequest({ kind: "production" }), context);

      expect(released).toHaveLength(1);
      expect(
        released[0]?.map((update) => `${update.status}:${update.phase ?? "-"}`),
      ).toEqual(["building:cloning", "building:building"]);
    });
  });

  /**
   * GC protects an image two ways: a running container references it, or a
   * deployment row names it in `imageTag`. Between the build finishing and
   * `docker run` there is neither, and that gap contains an unbounded wait for
   * the host mutation lock — so a GC pass landing in it reaps the image the
   * deployment is about to start, and the run fails with "Unable to find image
   * locally" for a tag built minutes earlier. Reserving the tag on the very
   * first report is what closes the window.
   */
  it("reserves the image tag before the build so GC cannot reap it", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, updates } = harness(dir, happyExec());
      const request = deploymentRequest({ kind: "production" });

      const final = await runner(request, context);

      const first = updates[0];
      expect(first?.status).toBe("building");
      expect(first?.phase).toBe("cloning");
      expect(first?.imageTag).toStartWith("forge/hello-world:");
      // The same tag the build goes on to produce, not a second spelling of
      // it — a reservation naming a different image protects nothing.
      const deploying = updates.find((update) => update.status === "deploying");
      expect(deploying?.imageTag).toBe(first?.imageTag);
      expect(final.status).toBe("ready");
      expect(request.deploymentId).toBeTruthy();
    });
  });

  /**
   * The digest is the scheduler's to write now. A run that wrote it, or
   * cleared `backing-up` itself, would tell the DR inventory the archive is
   * done before it exists.
   */
  it("never reports a digest or clears the backing-up phase itself", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, updates, ports } = harness(dir, happyExec());
      const request = deploymentRequest({ kind: "production" });

      await runner(request, context);

      for (const update of updates) {
        expect(update.imageDigest ?? null).toBeNull();
      }
      const readies = updates.filter((update) => update.status === "ready");
      expect(readies).toHaveLength(1);
      expect(readies[0]?.phase).toBe("backing-up");
      // The live container keeps its port once the run hands over.
      expect([...ports.reservations().values()]).toContain(
        request.deploymentId,
      );
    });
  });

  it("schedules the recovery push exactly once, after the log is closed", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, updates, scheduled } = harness(dir, happyExec());
      const request = deploymentRequest({ kind: "production" });

      const final = await runner(request, context);

      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]?.logClosed).toBe(true);
      expect(scheduled[0]?.job.request.deploymentId).toBe(request.deploymentId);
      expect(scheduled[0]?.job.serving).toEqual(final);
      const deploying = updates.find((update) => update.status === "deploying");
      expect(scheduled[0]?.job.localImage).toBe(deploying?.imageTag ?? "");
    });
  });

  /**
   * The push used to sit inside the health `try`, whose catch removes the
   * container and rethrows, and later at the end of the run. Now the run is
   * over before the push starts, so nothing it does can reach the container.
   */
  it("finishes without waiting on the push and never tears down the serving container", async () => {
    await withTempDir(async (dir) => {
      const exec = happyExec();
      const { runner, context, routes, scheduled } = harness(dir, exec);
      const request = deploymentRequest({ kind: "production" });

      // Nothing ever completes the scheduled job; the run must not care.
      const final = await runner(request, context);

      expect(final.status).toBe("ready");
      expect(final.error ?? null).toBeNull();
      expect(scheduled).toHaveLength(1);
      expect(routes.published).toHaveLength(1);
      const started = exec.commands.findIndex((command) =>
        command.startsWith("docker run"),
      );
      expect(started).toBeGreaterThan(-1);
      expect(
        exec.commands
          .slice(started)
          .some((command) =>
            command.includes(`rm --force dpl-${request.deploymentId}`),
          ),
      ).toBe(false);
    });
  });

  function lockRecorder() {
    const events: string[] = [];
    const violations: string[] = [];
    let held = false;
    let acquired = 0;
    let releasedCount = 0;
    return {
      events,
      violations,
      get held() {
        return held;
      },
      get acquired() {
        return acquired;
      },
      get released() {
        return releasedCount;
      },
      acquire: async (owner: string) => {
        if (!/^deployment:/.test(owner)) violations.push(`owner ${owner}`);
        if (held) violations.push("acquired while already held");
        held = true;
        acquired += 1;
        events.push("acquire");
        return async () => {
          if (!held) violations.push("released while not held");
          held = false;
          releasedCount += 1;
          events.push("release");
        };
      },
      guard: (base: FakeExec): FakeExec => ({
        ...base,
        exec: async (options) => {
          const [binary, verb, ...rest] = options.command;
          if (
            binary === "docker" &&
            (verb === "run" || verb === "stop" || verb === "rm")
          ) {
            if (!held) violations.push(`docker ${verb} without the lock`);
            events.push(`docker:${verb}:${rest.join(" ")}`);
          }
          return base.exec(options);
        },
      }),
      note: (event: string, mustHold: boolean) => {
        if (held !== mustHold)
          violations.push(`${event} with the lock ${held ? "held" : "free"}`);
        events.push(event);
      },
    };
  }

  it("schedules the recovery push with the host mutation lock released", async () => {
    await withTempDir(async (dir) => {
      const lock = lockRecorder();
      const heldAtSchedule: boolean[] = [];
      const { runner, context } = harness(dir, lock.guard(happyExec()), {
        acquireHostMutationLock: lock.acquire,
        scheduleRecoveryPush: () => {
          heldAtSchedule.push(lock.held);
        },
      });

      await runner(deploymentRequest({ kind: "production" }), context);

      expect(heldAtSchedule).toEqual([false]);
      expect(lock.violations).toEqual([]);
      expect(lock.held).toBe(false);
      expect(lock.released).toBe(lock.acquired);
    });
  });

  it("takes the lock separately for container start, route publish and reap-stop", async () => {
    await withTempDir(async (dir) => {
      const lock = lockRecorder();
      const { runner, context } = harness(dir, lock.guard(supersedingExec()), {
        acquireHostMutationLock: lock.acquire,
        routes: {
          publish: async () => {
            lock.note("publish", true);
          },
          withdraw: async () => {},
        },
      });

      await runner(deploymentRequest({ kind: "production" }), context);

      expect(lock.violations).toEqual([]);
      const run = lock.events.findIndex((event) =>
        event.startsWith("docker:run"),
      );
      const publish = lock.events.indexOf("publish");
      const stop = lock.events.findIndex(
        (event) =>
          event.startsWith("docker:stop") && event.includes("container-old"),
      );
      expect(run).toBeGreaterThan(-1);
      expect(publish).toBeGreaterThan(run);
      expect(stop).toBeGreaterThan(publish);
      // A release and a fresh acquire between each pair: three holds, not one.
      const between = (from: number, to: number) => lock.events.slice(from, to);
      expect(between(run, publish)).toContain("release");
      expect(between(run, publish)).toContain("acquire");
      expect(between(publish, stop)).toContain("release");
      expect(between(publish, stop)).toContain("acquire");
      expect(lock.held).toBe(false);
      expect(lock.released).toBe(lock.acquired);
    });
  });

  it("does not hold the lock while polling health or sleeping through the drain", async () => {
    await withTempDir(async (dir) => {
      const lock = lockRecorder();
      let probes = 0;
      let sleeps = 0;
      const { runner, context } = harness(dir, lock.guard(supersedingExec()), {
        acquireHostMutationLock: lock.acquire,
        healthProbe: async () => {
          probes += 1;
          lock.note("probe", false);
          return probes < 3 ? null : 200;
        },
        sleep: async () => {
          sleeps += 1;
          lock.note("sleep", false);
        },
      });

      const final = await runner(
        deploymentRequest({ kind: "production" }),
        context,
      );

      expect(final.status).toBe("ready");
      expect(probes).toBe(3);
      expect(sleeps).toBeGreaterThan(0);
      expect(lock.violations).toEqual([]);
    });
  });

  it("takes the lock again to clean up a container that failed its health gate", async () => {
    await withTempDir(async (dir) => {
      const lock = lockRecorder();
      const { runner, context } = harness(dir, lock.guard(exitedExec()), {
        acquireHostMutationLock: lock.acquire,
        healthProbe: async () => null,
      });
      const request = deploymentRequest({ kind: "production" });

      await expect(runner(request, context)).rejects.toThrow();

      expect(lock.violations).toEqual([]);
      const run = lock.events.findIndex((event) =>
        event.startsWith("docker:run"),
      );
      const cleanup = lock.events.findIndex(
        (event, index) =>
          index > run &&
          event.startsWith("docker:rm") &&
          event.includes(`dpl-${request.deploymentId}`),
      );
      expect(run).toBeGreaterThan(-1);
      expect(cleanup).toBeGreaterThan(run);
      expect(lock.events.slice(run, cleanup)).toContain("release");
      expect(lock.events.slice(run, cleanup)).toContain("acquire");
      expect(lock.held).toBe(false);
      expect(lock.released).toBe(lock.acquired);
    });
  });

  it("builds, allocates a port, starts, reaps, then reports ready", async () => {
    await withTempDir(async (dir) => {
      const timeline: string[] = [];
      const base = supersedingExec();
      const exec: FakeExec = {
        ...base,
        exec: async (options) => {
          const line = options.command.join(" ");
          if (line.includes("nixpacks build")) timeline.push("build");
          if (line.startsWith("docker run")) timeline.push("run");
          if (line.startsWith("docker stop") && line.includes("container-old"))
            timeline.push("reap");
          return base.exec(options);
        },
      };
      class RecordingPorts extends PortAllocator {
        override async allocate(owner: string): Promise<number> {
          timeline.push("allocate");
          return super.allocate(owner);
        }
      }
      const { runner } = harness(dir, exec, {
        ports: new RecordingPorts({ probe: async () => false }),
      });
      const context = {
        signal: new AbortController().signal,
        report: async (update: DeploymentStatusUpdate) => {
          if (update.status === "ready") timeline.push("ready");
        },
        releaseBuildSlot: () => {},
      };

      await runner(deploymentRequest({ kind: "production" }), context);

      const at = (event: string) => timeline.indexOf(event);
      expect(at("build")).toBeGreaterThan(-1);
      expect(at("allocate")).toBeGreaterThan(at("build"));
      expect(at("run")).toBeGreaterThan(at("allocate"));
      expect(at("reap")).toBeGreaterThan(at("run"));
      expect(at("ready")).toBeGreaterThan(at("reap"));
    });
  });

  it("releases the port when the container fails to start", async () => {
    await withTempDir(async (dir) => {
      const exec = fakeExec((call) =>
        call.command[0] === "docker" && call.command[1] === "run"
          ? { exitCode: 1, stderr: "port is already allocated" }
          : undefined,
      );
      const { runner, context, ports, scheduled } = harness(dir, exec);

      await expect(
        runner(deploymentRequest({ kind: "production" }), context),
      ).rejects.toThrow();

      expect(ports.reservations().size).toBe(0);
      expect(scheduled).toHaveLength(0);
    });
  });

  it("releases the port when the container fails its health gate", async () => {
    await withTempDir(async (dir) => {
      const { runner, context, ports, scheduled } = harness(dir, exitedExec(), {
        healthProbe: async () => null,
      });

      await expect(
        runner(deploymentRequest({ kind: "production" }), context),
      ).rejects.toThrow();

      expect(ports.reservations().size).toBe(0);
      expect(scheduled).toHaveLength(0);
    });
  });

  it("releases the host mutation lock after a runtime failure", async () => {
    await withTempDir(async (dir) => {
      let acquired = 0;
      let released = 0;
      const exec = fakeExec((call) =>
        call.command[0] === "docker" && call.command[1] === "run"
          ? { exitCode: 1, stderr: "runtime failed" }
          : undefined,
      );
      const { runner, context } = harness(dir, exec, {
        acquireHostMutationLock: async () => {
          acquired += 1;
          return async () => {
            released += 1;
          };
        },
      });

      await expect(runner(deploymentRequest(), context)).rejects.toThrow(
        /runtime failed/,
      );
      expect(acquired).toBe(1);
      expect(released).toBe(1);
    });
  });

  it("never releases the build slot early when the build fails", async () => {
    await withTempDir(async (dir) => {
      const exec = fakeExec((call) =>
        call.command.includes("build")
          ? { exitCode: 1, stderr: "missing lockfile" }
          : undefined,
      );
      const { runner, context, released } = harness(dir, exec);

      await expect(runner(deploymentRequest(), context)).rejects.toThrow();

      // Nothing to hand back early: the queue releases it on the way out.
      expect(released).toHaveLength(0);
    });
  });

  it("holds the port for a ready deployment and frees it on failure", async () => {
    await withTempDir(async (dir) => {
      const good = happyExec();
      const first = harness(dir, good);
      await first.runner(deploymentRequest(), first.context);
      expect(first.ports.reservations().size).toBe(1);

      const bad = fakeExec((call) =>
        call.command.includes("build")
          ? { exitCode: 1, stderr: "nixpacks exploded" }
          : undefined,
      );
      const second = harness(dir, bad);
      await expect(
        second.runner(deploymentRequest(), second.context),
      ).rejects.toThrow(/nixpacks exploded/);
      expect(second.ports.reservations().size).toBe(0);
    });
  });

  it("reaps the superseded production container before reporting ready", async () => {
    await withTempDir(async (dir) => {
      const exec = fakeExec((call) => {
        if (call.command[0] === "docker" && call.command[1] === "run") {
          return { stdout: "container-new\n" };
        }
        if (call.command.includes("{{.State.Running}}"))
          return { stdout: "true\n" };
        if (call.command.includes("ps")) {
          return { stdout: "container-old\tdeployment-old\n" };
        }
        return undefined;
      });
      const { runner, context, updates } = harness(dir, exec);

      await runner(deploymentRequest({ kind: "production" }), context);

      expect(updates.at(-1)?.status).toBe("ready");
      expect(exec.find("docker stop")?.command).toContain("container-old");
      const psIndex = exec.commands.findIndex((command) =>
        command.startsWith("docker ps"),
      );
      expect(psIndex).toBeGreaterThan(-1);
      // Exactly one ready report, and it is the last thing the run says.
      expect(
        updates.filter((update) => update.status === "ready"),
      ).toHaveLength(1);
    });
  });

  it("leaves a readable log behind for a failed build", async () => {
    await withTempDir(async (dir) => {
      const exec = fakeExec((call) =>
        call.command.includes("build")
          ? { exitCode: 1, stderr: "missing lockfile" }
          : undefined,
      );
      const { runner, context, logs } = harness(dir, exec);
      const request = deploymentRequest();

      await expect(runner(request, context)).rejects.toThrow();

      const lines: string[] = [];
      for await (const line of logs.stream(request.deploymentId))
        lines.push(line);
      expect(lines.join("\n")).toContain("deployment failed");
      expect(lines.join("\n")).toContain("missing lockfile");
    });
  });
});

/**
 * The real router and a stateful Docker, so what is asserted is what a visitor
 * would get: which container answers the domain, and whether it is running.
 */
describe("createDeploymentRunner replacing a live production container", () => {
  const APP = "app.denizlg24.com";
  const WWW = "www.denizlg24.com";
  const OLD_OWN = "hello-old.denizlg24.com";
  const NEW_OWN = "hello-new.denizlg24.com";
  const OLD_UPSTREAM = "127.0.0.1:1001";
  const BEFORE = {
    [OLD_OWN]: OLD_UPSTREAM,
    [APP]: OLD_UPSTREAM,
    [WWW]: `-> https://${APP}`,
  };

  type DockerHooks = NonNullable<Parameters<typeof fakeDocker>[1]>;

  async function withLiveSlot(
    options: {
      kind?: "production" | "preview" | "environment";
      previous?: Partial<FakeContainer> | null;
      others?: string[];
      before?: DockerHooks["before"];
      onDrain?: (slot: {
        controller: AbortController;
        admin: ReturnType<typeof fakeCaddyAdmin>;
        router: CaddyRouter;
        docker: ReturnType<typeof fakeDocker>;
        deploymentId: string;
        readState: () => string;
      }) => void | Promise<void>;
      onStop?: (controller: AbortController, readState: () => string) => void;
      pipeline?: Partial<PipelineOptions>;
    },
    body: (
      slot: ReturnType<typeof harness> & {
        run: () => Promise<DeploymentStatusUpdate>;
        admin: ReturnType<typeof fakeCaddyAdmin>;
        router: CaddyRouter;
        docker: ReturnType<typeof fakeDocker>;
        deploymentId: string;
        events: string[];
        outages: string[];
        newUpstream: () => string;
        logText: () => Promise<string>;
        readState: () => string;
      },
    ) => Promise<void>,
  ): Promise<void> {
    await withTempDir(async (dir) => {
      const request = deploymentRequest({
        kind: options.kind ?? "production",
        hostname: NEW_OWN,
      });
      const { deploymentId, targetId } = request;
      const admin = fakeCaddyAdmin();
      const router = new CaddyRouter({
        statePath: join(dir, "caddy", "config.json"),
        fetchImplementation: admin.implementation,
      });
      const readState = () =>
        readFileSync(join(dir, "caddy", "config.json"), "utf8");
      const previous = {
        projectSlug: "hello-world",
        kind: "production" as const,
      };
      await router.publish({
        ...previous,
        deploymentId: "dep-old",
        hostname: OLD_OWN,
        port: 1001,
      });
      await router.rehost("dep-old", [OLD_OWN, APP], {
        redirects: [{ hostname: WWW, to: APP }],
      });
      const live = (id: string, port: number): FakeContainer => ({
        id: `cid-${id}`,
        deploymentId: id,
        targetId,
        kind: "production",
        port,
        running: true,
      });
      const containers =
        options.previous === null
          ? []
          : [{ ...live("dep-old", 1001), ...options.previous }];
      for (const [index, id] of (options.others ?? []).entries()) {
        await router.publish({
          ...previous,
          deploymentId: id,
          hostname: `${id}.denizlg24.com`,
          port: 1002 + index,
        });
        containers.push(live(id, 1002 + index));
      }
      admin.loads.length = 0;

      const events: string[] = [];
      const outages: string[] = [];
      const controller = new AbortController();
      const upstreams = () =>
        docker.containers
          .filter((container) => container.running)
          .map((container) => `127.0.0.1:${container.port}`);
      const checkSite = (moment: string) => {
        const upstream = admin.current[APP];
        if (upstream === undefined || !upstreams().includes(upstream)) {
          outages.push(`${moment}: ${APP} -> ${upstream}`);
        }
      };
      const docker = fakeDocker(containers, {
        before: options.before,
        after: (verb, container) => {
          const which =
            container?.deploymentId === deploymentId
              ? "new"
              : container?.deploymentId;
          events.push(`${verb}:${which}`);
          checkSite(`${verb}:${which}`);
          if (verb === "stop") options.onStop?.(controller, readState);
        },
      });
      const newUpstream = () => {
        const started = docker.containers.find(
          (container) => container.deploymentId === deploymentId,
        );
        return `127.0.0.1:${started?.port}`;
      };
      admin.onAccepted = (names) => {
        events.push(
          `load:${names[APP] === OLD_UPSTREAM ? "domain-on-old" : "domain-on-new"}`,
        );
        checkSite("load");
      };

      const parts = harness(dir, docker, {
        routes: router,
        healthProbe: async () => {
          events.push("probe");
          return 200;
        },
        sleep: async (ms) => {
          events.push(`sleep:${ms}`);
          await options.onDrain?.({
            controller,
            admin,
            router,
            docker,
            deploymentId,
            readState,
          });
        },
        acquireHostMutationLock: async (_owner, signal) => {
          signal.throwIfAborted();
          return async () => {};
        },
        ...options.pipeline,
      });
      const run = () =>
        parts.runner(request, {
          ...parts.context,
          signal: controller.signal,
          report: async (update) => {
            if (update.status === "ready") events.push("ready");
            await parts.context.report(update);
          },
        });
      const logText = async () => {
        const lines: string[] = [];
        for await (const line of parts.logs.stream(deploymentId)) {
          lines.push(line);
        }
        return lines.join("\n");
      };

      await body({
        ...parts,
        run,
        admin,
        router,
        docker,
        deploymentId,
        events,
        outages,
        newUpstream,
        logText,
        readState,
      });
    });
  }

  /** The agent coming back up on the state it had written at some moment. */
  async function rehostOldAfterRestart(
    state: string,
    deploymentId = "dep-old",
  ): Promise<{ accepted: boolean; domain: string | undefined }> {
    return withTempDir(async (dir) => {
      await mkdir(join(dir, "caddy"), { recursive: true });
      await writeFile(join(dir, "caddy", "config.json"), state);
      const admin = fakeCaddyAdmin();
      const router = new CaddyRouter({
        statePath: join(dir, "caddy", "config.json"),
        fetchImplementation: admin.implementation,
      });
      await router.restore();
      const accepted = await router.rehost(deploymentId, [
        `${deploymentId}-own.denizlg24.com`,
        APP,
      ]);
      return { accepted, domain: admin.current[APP] };
    });
  }

  it("publishes, gates, hands over, drains, removes the old container, then reports ready", async () => {
    await withLiveSlot({}, async ({ run, events }) => {
      await run();

      expect(events.filter((event) => event !== "probe")).toEqual([
        "run:new",
        "load:domain-on-old",
        "load:domain-on-new",
        "sleep:10000",
        "stop:dep-old",
        "rm:dep-old",
        "ready",
      ]);
      const probe = events.indexOf("probe");
      expect(probe).toBeGreaterThan(events.indexOf("run:new"));
      expect(probe).toBeLessThan(events.indexOf("load:domain-on-new"));
    });
  });

  it("never leaves the domain on a container that is not running", async () => {
    await withLiveSlot({}, async ({ run, outages, admin, newUpstream }) => {
      const final = await run();

      expect(outages).toEqual([]);
      expect(newUpstream()).toBe(`127.0.0.1:${final.port}`);
      expect(admin.current[APP]).toBe(newUpstream());
      expect(admin.current[NEW_OWN]).toBe(newUpstream());
      expect(admin.current[WWW]).toBe(`-> https://${APP}`);
    });
  });

  it("refuses the control plane's attempt to move the domain back mid-deploy", async () => {
    const answers: boolean[] = [];
    await withLiveSlot(
      {
        onDrain: async ({ router }) => {
          answers.push(await router.rehost("dep-old", [OLD_OWN, APP]));
        },
      },
      async ({ run, router, admin, outages, newUpstream }) => {
        await run();
        answers.push(await router.rehost("dep-old", [OLD_OWN, APP]));

        expect(answers).toEqual([false, false]);
        expect(outages).toEqual([]);
        expect(admin.current[APP]).toBe(newUpstream());
      },
    );
  });

  it.each([
    { name: "on a target's first deployment", options: { previous: null } },
    {
      name: "when the previous production container is not running",
      options: { previous: { running: false } },
    },
    {
      name: "when only another target's production container is running",
      options: { previous: { targetId: "another-target" } },
    },
    { name: "for a preview", options: { kind: "preview" as const } },
    { name: "for an environment", options: { kind: "environment" as const } },
  ])("does not hand over $name", async ({ options }) => {
    await withLiveSlot(
      options,
      async ({ run, admin, docker, deploymentId }) => {
        const others = docker.running();
        const final = await run();

        expect(final.status).toBe("ready");
        // Its own name and nothing else.
        expect(admin.loads).toHaveLength(1);
        expect(admin.current[APP]).toBe(OLD_UPSTREAM);
        expect(docker.running()).toEqual([...others, deploymentId].sort());
      },
    );
  });

  function rejectHandover(admin: ReturnType<typeof fakeCaddyAdmin>) {
    admin.reject = (names) => names[APP] !== OLD_UPSTREAM;
  }

  it("fails and leaves the old deployment serving when Caddy rejects the handover", async () => {
    await withLiveSlot(
      {},
      async ({ run, admin, docker, router, events, outages }) => {
        const before = structuredClone(router.routes());
        rejectHandover(admin);

        await expect(run()).rejects.toThrow();

        expect(router.routes()).toEqual(before);
        expect(admin.current).toEqual(BEFORE);
        expect(docker.containers.map((item) => item.deploymentId)).toEqual([
          "dep-old",
        ]);
        expect(docker.running()).toEqual(["dep-old"]);
        expect(outages).toEqual([]);
        expect(events).not.toContain("ready");
      },
    );
  });

  it("fails and puts the old deployment back when cancelled during the drain", async () => {
    await withLiveSlot(
      { onDrain: ({ controller }) => controller.abort(new Error("cancelled")) },
      async ({ run, admin, docker, router, events, outages }) => {
        const before = structuredClone(router.routes());

        await expect(run()).rejects.toThrow();

        expect(router.routes()).toEqual(before);
        expect(admin.current).toEqual(BEFORE);
        expect(docker.containers.map((item) => item.deploymentId)).toEqual([
          "dep-old",
        ]);
        expect(docker.running()).toEqual(["dep-old"]);
        expect(outages).toEqual([]);
        expect(events).not.toContain("ready");
      },
    );
  });

  it("lets the old deployment be rehosted again after a failed deploy", async () => {
    await withLiveSlot(
      { onDrain: ({ controller }) => controller.abort(new Error("cancelled")) },
      async ({ run, router }) => {
        await expect(run()).rejects.toThrow();
        expect(await router.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
      },
    );
  });

  it("keeps the new container and throws the original error when the routes cannot be restored", async () => {
    await withLiveSlot(
      {
        onDrain: ({ admin }) => {
          admin.reject = () => true;
          throw new Error("drain exploded");
        },
      },
      async ({
        run,
        admin,
        docker,
        deploymentId,
        events,
        outages,
        newUpstream,
      }) => {
        await expect(run()).rejects.toThrow("drain exploded");

        expect(docker.running()).toEqual(["dep-old", deploymentId].sort());
        expect(admin.current[APP]).toBe(newUpstream());
        expect(outages).toEqual([]);
        expect(events).not.toContain("ready");
      },
    );
  });

  it("still reports ready when removing the stopped container fails", async () => {
    await withLiveSlot(
      {
        before: (verb, container) => {
          if (verb === "rm" && container?.deploymentId === "dep-old") {
            throw new Error("rm exploded");
          }
          return undefined;
        },
      },
      async ({ run, admin, docker, deploymentId, newUpstream, logText }) => {
        const final = await run();

        expect(final.status).toBe("ready");
        expect(docker.running()).toEqual([deploymentId]);
        expect(admin.current[APP]).toBe(newUpstream());
        expect(await logText()).toContain("rm exploded");
      },
    );
  });

  it("still reports ready when it is cancelled after the old container stopped", async () => {
    await withLiveSlot(
      { onStop: (controller) => controller.abort(new Error("cancelled")) },
      async ({ run, admin, docker, deploymentId, newUpstream, outages }) => {
        const final = await run();

        expect(final.status).toBe("ready");
        expect(docker.running()).toEqual([deploymentId]);
        expect(admin.current[APP]).toBe(newUpstream());
        expect(outages).toEqual([]);
      },
    );
  });

  it("releases only the predecessor whose container would not stop", async () => {
    await withLiveSlot(
      {
        others: ["dep-stuck"],
        before: (verb, container) =>
          verb === "stop" && container?.deploymentId === "dep-stuck"
            ? { exitCode: 1, stderr: "cannot stop" }
            : undefined,
      },
      async ({ run, router, docker, deploymentId, outages }) => {
        const final = await run();

        expect(final.status).toBe("ready");
        expect(docker.running()).toEqual(["dep-stuck", deploymentId].sort());
        expect(outages).toEqual([]);
        expect(
          await router.rehost("dep-stuck", ["dep-stuck.denizlg24.com"]),
        ).toBe(true);
        expect(await router.rehost("dep-old", [OLD_OWN, APP])).toBe(false);
      },
    );
  });

  it("fails without stopping the old container when the new route is withdrawn during the drain", async () => {
    await withLiveSlot(
      {
        onDrain: ({ router, deploymentId }) => router.withdraw(deploymentId),
      },
      async ({ run, admin, docker, events, outages }) => {
        await expect(run()).rejects.toThrow();

        expect(events).not.toContain("stop:dep-old");
        expect(events).not.toContain("rm:dep-old");
        expect(events).not.toContain("ready");
        expect(admin.current).toEqual(BEFORE);
        expect(docker.running()).toEqual(["dep-old"]);
        expect(outages).toEqual([]);
      },
    );
  });

  it("keeps the old deployment serving when the new one is torn down during the drain", async () => {
    await withLiveSlot(
      {
        onDrain: async ({ router, docker, deploymentId }) => {
          await teardownDeployment({
            deploymentId,
            exec: docker.exec,
            routes: router,
          });
        },
      },
      async ({ run, admin, docker, router, events, outages }) => {
        await expect(run()).rejects.toThrow();

        expect(events).not.toContain("stop:dep-old");
        expect(events).not.toContain("ready");
        expect(admin.current).toEqual(BEFORE);
        expect(docker.running()).toEqual(["dep-old"]);
        expect(outages).toEqual([]);
        expect(await router.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
      },
    );
  });

  it("carries on when withdrawing the new route was rejected", async () => {
    await withLiveSlot(
      {
        onDrain: async ({ router, admin, deploymentId }) => {
          admin.reject = () => true;
          await expect(router.withdraw(deploymentId)).rejects.toThrow();
          admin.reject = () => false;
        },
      },
      async ({ run, admin, docker, deploymentId, newUpstream, outages }) => {
        expect((await run()).status).toBe("ready");
        expect(docker.running()).toEqual([deploymentId]);
        expect(admin.current[APP]).toBe(newUpstream());
        expect(outages).toEqual([]);
      },
    );
  });

  it("refuses the old deployment after a restart from the moment it stopped", async () => {
    const states: string[] = [];
    await withLiveSlot(
      { onStop: (_controller, readState) => states.push(readState()) },
      async ({ run, readState, newUpstream }) => {
        await run();
        states.push(readState());

        expect(states).toHaveLength(2);
        for (const state of states) {
          expect(await rehostOldAfterRestart(state)).toEqual({
            accepted: false,
            domain: newUpstream(),
          });
        }
      },
    );
  });

  it("accepts the old deployment after a restart during the drain", async () => {
    const states: string[] = [];
    await withLiveSlot(
      {
        onDrain: ({ readState }) => {
          states.push(readState());
        },
      },
      async ({ run }) => {
        await run();
        expect(await rehostOldAfterRestart(states[0] ?? "")).toEqual({
          accepted: true,
          domain: OLD_UPSTREAM,
        });
      },
    );
  });

  it("accepts a deployment whose container would not stop after a restart", async () => {
    await withLiveSlot(
      {
        others: ["dep-stuck"],
        before: (verb, container) =>
          verb === "stop" && container?.deploymentId === "dep-stuck"
            ? { exitCode: 1, stderr: "cannot stop" }
            : undefined,
      },
      async ({ run, readState }) => {
        await run();
        const state = readState();
        expect((await rehostOldAfterRestart(state, "dep-stuck")).accepted).toBe(
          true,
        );
        expect((await rehostOldAfterRestart(state)).accepted).toBe(false);
      },
    );
  });

  /** Free until `block`, then waits until the caller gives up or `free`. */
  function contendedLock() {
    let gate: Promise<void> | null = null;
    let open = () => {};
    return {
      block: () => {
        gate = new Promise((resolve) => {
          open = resolve;
        });
      },
      free: () => open(),
      acquire: async (_owner: string, signal: AbortSignal) => {
        signal.throwIfAborted();
        if (gate !== null) {
          await Promise.race([
            gate,
            new Promise<never>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason));
            }),
          ]);
        }
        return async () => {};
      },
    };
  }

  it.each([
    {
      name: "failed",
      interrupt: () => {
        throw new Error("drain exploded");
      },
    },
    {
      name: "was cancelled",
      interrupt: (controller: AbortController) =>
        controller.abort(new Error("drain exploded")),
    },
  ])(
    "gives the routes back without the lock, leaving the new container up, when the drain $name and the lock never comes",
    async ({ interrupt }) => {
      const lock = contendedLock();
      await withLiveSlot(
        {
          onDrain: ({ controller }) => {
            lock.block();
            interrupt(controller);
          },
          pipeline: {
            acquireHostMutationLock: lock.acquire,
            restoreLockWaitMs: 20,
          },
        },
        async ({
          run,
          admin,
          router,
          docker,
          deploymentId,
          events,
          outages,
          newUpstream,
        }) => {
          await expect(run()).rejects.toThrow("drain exploded");

          expect(admin.current).toEqual({
            ...BEFORE,
            [NEW_OWN]: newUpstream(),
          });
          expect(docker.running()).toEqual(["dep-old", deploymentId].sort());
          expect(outages).toEqual([]);
          expect(events).not.toContain("ready");
          expect(await router.rehost("dep-old", [OLD_OWN, APP])).toBe(true);
        },
      );
    },
  );

  it("never moves the domain back to a stopped container when the lock is lost after the stop", async () => {
    const lock = contendedLock();
    await withLiveSlot(
      {
        onStop: (controller) => {
          lock.block();
          controller.abort(new Error("cancelled"));
        },
        pipeline: {
          acquireHostMutationLock: lock.acquire,
          restoreLockWaitMs: 20,
        },
      },
      async ({ run, admin, router, docker, deploymentId, newUpstream }) => {
        expect((await run()).status).toBe("ready");

        expect(docker.running()).toEqual([deploymentId]);
        expect(admin.current[APP]).toBe(newUpstream());
        expect(await router.rehost("dep-old", [OLD_OWN, APP])).toBe(false);
      },
    );
  });

  it("restores once a busy lock comes free within the wait", async () => {
    const lock = contendedLock();
    await withLiveSlot(
      {
        onDrain: () => {
          lock.block();
          setTimeout(lock.free, 20);
          throw new Error("drain exploded");
        },
        pipeline: {
          acquireHostMutationLock: lock.acquire,
          restoreLockWaitMs: 4_000,
        },
      },
      async ({ run, admin, docker, outages }) => {
        await expect(run()).rejects.toThrow("drain exploded");

        expect(admin.current).toEqual(BEFORE);
        expect(docker.running()).toEqual(["dep-old"]);
        expect(outages).toEqual([]);
      },
    );
  });
});
