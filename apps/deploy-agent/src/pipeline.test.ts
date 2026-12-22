import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import type { DeploymentStatusUpdate } from "@repo/schemas/cloud";

import { BuildLogStore } from "./build-log";
import {
  deploymentRequest,
  type FakeExec,
  fakeExec,
  withTempDir,
} from "./fixtures";
import { createDeploymentRunner, type PipelineOptions } from "./pipeline";
import { PortAllocator } from "./ports";
import type { RecoveryPushJob } from "./recovery-push";
import type { RouteManager } from "./run";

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
