import { afterEach, describe, expect, it } from "bun:test";

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DEFAULT_LISTEN } from "./caddy";
import { agentConfigFromEnv, isPrivateBindAddress } from "./config";

const BASE_ENV: Record<string, string> = {
  AGENT_BIND_ADDRESS: "100.64.0.1",
  AGENT_TOKEN: "x".repeat(32),
  CONTROL_PLANE_URL: "https://api.denizlg24.com",
};

const TOUCHED = [
  "AGENT_BIND_ADDRESS",
  "AGENT_TOKEN",
  "AGENT_PORT",
  "CONTROL_PLANE_URL",
  "MAX_CONCURRENT_BUILDS",
  "CLAIM_POLL_MS",
  "HEARTBEAT_MS",
  "BUILD_ROOT",
  "LOG_ROOT",
  "CACHE_ROOT",
  "DOCKER_SOCKET",
  "DOCKER_DATA_ROOT",
  "BUILDX_BUILDER",
  "BUILDKIT_ENDPOINT",
  "SERIALIZE_BUN_INSTALLS",
  "BUILD_MEMORY_LIMIT_MB",
  "MEMORY_HEADROOM_MB",
  "CADDY_LISTEN",
  "RECOVERY_REGISTRY_PREFIX",
  "DR_HOST_MUTATION_LOCK_PATH",
  "BUILD_CGROUP_PATH",
  "MAX_IN_FLIGHT",
  "GIT_MIRROR_ROOT",
  "GIT_MIRROR_KEEP_SHAS",
  "IMAGE_HANDOFF",
  "IMAGE_REGISTRY_PUSH_ADDRESS",
  "IMAGE_REGISTRY_PULL_ADDRESS",
  "IMAGE_REGISTRY_CONTAINER",
  "CONTROL_PLANE_TIMEOUT_MS",
  "CONTROL_PLANE_TERMINAL_TIMEOUT_MS",
];

/** Nothing at this path, so capacity never depends on the machine running the tests. */
const NO_CGROUP = join(tmpdir(), `forge-no-cgroup-${crypto.randomUUID()}`);

function configWith(overrides: Record<string, string | undefined> = {}) {
  for (const name of TOUCHED) delete process.env[name];
  for (const [name, value] of Object.entries({
    ...BASE_ENV,
    BUILD_CGROUP_PATH: NO_CGROUP,
    ...overrides,
  })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  return agentConfigFromEnv();
}

afterEach(() => {
  for (const name of TOUCHED) delete process.env[name];
});

describe("isPrivateBindAddress", () => {
  it("accepts loopback, private and CGNAT addresses", () => {
    expect(isPrivateBindAddress("127.0.0.1")).toBe(true);
    expect(isPrivateBindAddress("::1")).toBe(true);
    expect(isPrivateBindAddress("10.1.2.3")).toBe(true);
    expect(isPrivateBindAddress("172.16.0.1")).toBe(true);
    expect(isPrivateBindAddress("192.168.1.4")).toBe(true);
    expect(isPrivateBindAddress("169.254.1.1")).toBe(true);
    expect(isPrivateBindAddress("100.64.0.1")).toBe(true);
  });

  it("rejects publicly routable addresses", () => {
    expect(isPrivateBindAddress("8.8.8.8")).toBe(false);
    expect(isPrivateBindAddress("172.32.0.1")).toBe(false);
    expect(isPrivateBindAddress("100.128.0.1")).toBe(false);
    expect(isPrivateBindAddress("not-an-address")).toBe(false);
  });
});

describe("agentConfigFromEnv", () => {
  it("applies documented defaults", () => {
    const config = configWith();
    expect(config.port).toBe(4_010);
    expect(config.maxConcurrentBuilds).toBe(1);
    expect(config.claimPollMs).toBe(3_000);
    expect(config.buildRoot).toBe("/srv/forge/builds");
    expect(config.dockerSocket).toBe("/var/run/docker.sock");
    expect(config.dockerDataRoot).toBe("/var/lib/docker");
    expect(config.buildxBuilder).toBe("forge");
    expect(config.buildkitEndpoint).toBeNull();
    expect(config.serializeBunInstalls).toBe(true);
    expect(config.memoryHeadroomMb).toBe(1_024);
    expect(config.caddyListen).toBe(DEFAULT_LISTEN);
    expect(config.recoveryRegistryPrefix).toBe(
      "ghcr.io/denizlg24/forge-recovery",
    );
    expect(config.hostMutationLockPath).toBe(
      "/var/lib/deniz-dr/locks/forge.lock",
    );
  });

  it("treats a whitespace Caddy listen address as unset", () => {
    expect(configWith({ CADDY_LISTEN: "   " }).caddyListen).toBe(
      DEFAULT_LISTEN,
    );
  });

  it("refuses a wildcard bind address", () => {
    expect(() => configWith({ AGENT_BIND_ADDRESS: "0.0.0.0" })).toThrow(
      /wildcard/,
    );
    expect(() => configWith({ AGENT_BIND_ADDRESS: "::" })).toThrow(/wildcard/);
  });

  it("refuses a publicly routable bind address", () => {
    expect(() => configWith({ AGENT_BIND_ADDRESS: "8.8.8.8" })).toThrow(
      /loopback, private/,
    );
  });

  it("refuses a missing bind address rather than defaulting to one", () => {
    expect(() => configWith({ AGENT_BIND_ADDRESS: undefined })).toThrow(
      /AGENT_BIND_ADDRESS/,
    );
  });

  it("refuses a short token", () => {
    expect(() => configWith({ AGENT_TOKEN: "short" })).toThrow(/32 characters/);
  });

  it("refuses a non-http control plane URL", () => {
    expect(() =>
      configWith({ CONTROL_PLANE_URL: "ftp://example.com" }),
    ).toThrow(/http or https/);
    expect(() => configWith({ CONTROL_PLANE_URL: "not a url" })).toThrow(
      /absolute URL/,
    );
  });

  it("strips trailing slashes from the control plane URL", () => {
    const config = configWith({
      CONTROL_PLANE_URL: "https://api.denizlg24.com///",
    });
    expect(config.controlPlaneUrl).toBe("https://api.denizlg24.com");
  });

  it("bounds concurrency", () => {
    expect(configWith({ MAX_CONCURRENT_BUILDS: "4" }).maxConcurrentBuilds).toBe(
      4,
    );
    expect(() => configWith({ MAX_CONCURRENT_BUILDS: "0" })).toThrow(
      /integer from 1 to 4/,
    );
    expect(() => configWith({ MAX_CONCURRENT_BUILDS: "9" })).toThrow(
      /integer from 1 to 4/,
    );
  });

  it("bounds host memory headroom", () => {
    expect(configWith({ MEMORY_HEADROOM_MB: "2048" }).memoryHeadroomMb).toBe(
      2_048,
    );
    expect(() => configWith({ MEMORY_HEADROOM_MB: "64" })).toThrow(
      /integer from 128/,
    );
  });

  it("requires absolute paths", () => {
    expect(() => configWith({ BUILD_ROOT: "relative/path" })).toThrow(
      /absolute path/,
    );
    expect(() =>
      configWith({ DR_HOST_MUTATION_LOCK_PATH: "relative/forge.lock" }),
    ).toThrow(/absolute path/);
  });

  it("accepts only the managed BuildKit container transport", () => {
    const config = configWith({
      BUILDX_BUILDER: "forge-hdd",
      BUILDKIT_ENDPOINT: "docker-container://forge-buildkit",
    });
    expect(config.buildxBuilder).toBe("forge-hdd");
    expect(config.buildkitEndpoint).toBe("docker-container://forge-buildkit");
    expect(() =>
      configWith({ BUILDKIT_ENDPOINT: "tcp://127.0.0.1:1234" }),
    ).toThrow(/docker-container/);
  });

  it("can disable the HDD-only Bun install mutex", () => {
    expect(
      configWith({ SERIALIZE_BUN_INSTALLS: "false" }).serializeBunInstalls,
    ).toBe(false);
    expect(() => configWith({ SERIALIZE_BUN_INSTALLS: "sometimes" })).toThrow(
      /true or false/,
    );
  });
});

describe("agentConfigFromEnv: pipeline limits", () => {
  /** A build slice of 64 GB and 12 cores: floor(65536 / 6144) = 10, floor(12 / 2) = 6. */
  function withSlice<T>(body: (path: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), "forge-cgroup-"));
    try {
      writeFileSync(join(dir, "memory.max"), `${65_536 * 1024 * 1024}\n`);
      writeFileSync(join(dir, "cpu.max"), "1200000 100000\n");
      return body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("defaults the image hand-off, report timeouts and mirror retention", () => {
    const config = configWith();
    expect(config.imageHandoff.mode).toBe("docker-load");
    expect(config.controlPlaneTimeoutMs).toBe(10_000);
    expect(config.controlPlaneTerminalTimeoutMs).toBe(30_000);
    expect(config.gitMirrorKeepShas).toBe(20);
  });

  it("defaults the git mirror to its own root outside the builds", () => {
    expect(configWith().gitMirrorRoot).toBe("/srv/forge/git-mirrors");
  });

  it("leaves in-flight runs to the queue's default when unset", () => {
    expect(configWith().maxInFlight).toBeNull();
  });

  it("accepts docker-load and registry as the image hand-off", () => {
    expect(configWith({ IMAGE_HANDOFF: "docker-load" }).imageHandoff.mode).toBe(
      "docker-load",
    );
    expect(configWith({ IMAGE_HANDOFF: "registry" }).imageHandoff.mode).toBe(
      "registry",
    );
  });

  it("refuses any other image hand-off", () => {
    expect(() => configWith({ IMAGE_HANDOFF: "push" })).toThrow();
    expect(() => configWith({ IMAGE_HANDOFF: "Registry" })).toThrow();
  });

  it("defaults the registry addresses to the docker0 gateway and loopback", () => {
    const { imageHandoff } = configWith({ IMAGE_HANDOFF: "registry" });
    expect(imageHandoff.registryPushAddress).toBe("172.17.0.1:5001");
    expect(imageHandoff.registryPullAddress).toBe("127.0.0.1:5001");
  });

  it("turns the git mirror off with GIT_MIRROR_ROOT=off", () => {
    expect(configWith({ GIT_MIRROR_ROOT: "off" }).gitMirrorRoot).toBeNull();
  });

  it("refuses a git mirror root inside BUILD_ROOT", () => {
    expect(() =>
      configWith({
        BUILD_ROOT: "/srv/forge/builds",
        GIT_MIRROR_ROOT: "/srv/forge/builds/mirrors",
      }),
    ).toThrow();
  });

  it("accepts a git mirror root that only shares a name prefix with BUILD_ROOT", () => {
    expect(
      configWith({
        BUILD_ROOT: "/srv/forge/builds",
        GIT_MIRROR_ROOT: "/srv/forge/builds-mirrors",
      }).gitMirrorRoot,
    ).toBe("/srv/forge/builds-mirrors");
  });

  it("reads the mirror retention from GIT_MIRROR_KEEP_SHAS", () => {
    expect(configWith({ GIT_MIRROR_KEEP_SHAS: "5" }).gitMirrorKeepShas).toBe(5);
  });

  it("refuses MAX_IN_FLIGHT below the build capacity", () => {
    expect(() =>
      configWith({ MAX_CONCURRENT_BUILDS: "2", MAX_IN_FLIGHT: "1" }),
    ).toThrow();
  });

  it("accepts MAX_IN_FLIGHT equal to or above the build capacity", () => {
    expect(
      configWith({ MAX_CONCURRENT_BUILDS: "2", MAX_IN_FLIGHT: "2" })
        .maxInFlight,
    ).toBe(2);
    expect(
      configWith({ MAX_CONCURRENT_BUILDS: "2", MAX_IN_FLIGHT: "8" })
        .maxInFlight,
    ).toBe(8);
  });

  it("runs one build when no slice can be read and nothing is set", () => {
    const config = configWith();
    expect(config.maxConcurrentBuilds).toBe(1);
    expect(config.buildCapacity.source).toBe("default");
  });

  it("derives the build capacity from the slice when MAX_CONCURRENT_BUILDS is unset", () => {
    withSlice((slice) => {
      const config = configWith({
        BUILD_CGROUP_PATH: slice,
        BUILD_MEMORY_LIMIT_MB: "6144",
      });
      expect(config.maxConcurrentBuilds).toBe(6);
      expect(config.buildCapacity.source).toBe("cgroup");
    });
  });

  it("lets MAX_CONCURRENT_BUILDS rise to the derived capacity above four, and no further", () => {
    withSlice((slice) => {
      const env = { BUILD_CGROUP_PATH: slice, BUILD_MEMORY_LIMIT_MB: "6144" };
      expect(
        configWith({ ...env, MAX_CONCURRENT_BUILDS: "6" }).maxConcurrentBuilds,
      ).toBe(6);
      expect(() =>
        configWith({ ...env, MAX_CONCURRENT_BUILDS: "7" }),
      ).toThrow();
    });
  });

  it("lets an explicit MAX_CONCURRENT_BUILDS win below the derived capacity", () => {
    withSlice((slice) => {
      const config = configWith({
        BUILD_CGROUP_PATH: slice,
        BUILD_MEMORY_LIMIT_MB: "6144",
        MAX_CONCURRENT_BUILDS: "2",
      });
      expect(config.maxConcurrentBuilds).toBe(2);
      expect(config.buildCapacity.source).toBe("env");
    });
  });
});
