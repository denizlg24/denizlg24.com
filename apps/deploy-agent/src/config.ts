import { relative } from "node:path";

import { requiredEnv } from "@repo/cloud-core";
import { DEFAULT_ACCESS_LOG_ROOT, DEFAULT_LISTEN } from "./caddy";
import {
  type BuildCapacity,
  buildkitMaxParallelism,
  capacityCeiling,
  readCgroupLimits,
  resolveBuildCapacity,
} from "./capacity";
import { DEFAULT_MIRROR_KEEP_SHAS } from "./git-mirror";
import {
  DEFAULT_REGISTRY_PULL_ADDRESS,
  DEFAULT_REGISTRY_PUSH_ADDRESS,
  type ImageHandoffConfig,
} from "./image-handoff";

export interface AgentConfig {
  bindAddress: string;
  port: number;
  token: string;
  controlPlaneUrl: string;
  /** Concurrent builds: `MAX_CONCURRENT_BUILDS`, else derived from the build slice, else 1. */
  maxConcurrentBuilds: number;
  buildCapacity: BuildCapacity;
  /** Matching worker-wide BuildKit solve-step cap; `forge-agent-install` renders the same figure. */
  buildkitMaxParallelism: number;
  /** Ceiling on runs in flight, build slot or not. Null leaves the queue's default of four per slot. */
  maxInFlight: number | null;
  /** The cgroup the build capacity is read from. */
  buildCgroupPath: string;
  claimPollMs: number;
  heartbeatMs: number;
  buildRoot: string;
  /** Shared bare repositories builds check out of. Null clones afresh per build. */
  gitMirrorRoot: string | null;
  gitMirrorKeepShas: number;
  imageHandoff: ImageHandoffConfig;
  /** The container `registry garbage-collect` runs in, for `registry` hand-off. */
  imageRegistryContainer: string;
  controlPlaneTimeoutMs: number;
  /** Terminal reports carry the work of a whole run; they are worth waiting longer for. */
  controlPlaneTerminalTimeoutMs: number;
  logRoot: string;
  accessLogRoot: string;
  cacheRoot: string;
  dockerSocket: string;
  dockerDataRoot: string;
  buildxBuilder: string;
  buildkitEndpoint: string | null;
  /** Serialize Bun cache mounts when the BuildKit worker is rotational. */
  serializeBunInstalls: boolean;
  /** Narrow a generated Dockerfile's pre-install copy to dependency manifests. */
  scopeInstallCopy: boolean;
  dockerNetwork: string;
  caddyAdminUrl: string;
  caddyListen: string;
  caddyStatePath: string;
  buildMemoryLimitMb: number;
  /** Held back for the OS, dockerd, this agent and Caddy. */
  memoryHeadroomMb: number;
  healthPollMs: number;
  drainMs: number;
  /** Private GHCR namespace that holds exact successful deployment images. */
  recoveryRegistryPrefix: string;
  /** Shared with root-run DR backup so route/container snapshots are atomic. */
  hostMutationLockPath: string;
  /**
   * The agent is unprivileged and cannot reboot the host. Creating this file
   * is the whole request: `forge-reboot.path` watches for it as root.
   */
  rebootSentinelPath: string;
}

/**
 * The agent can start containers and run builds as root, so the one property
 * that must hold unconditionally is "unreachable from the public internet".
 * Binding is therefore restricted to loopback, RFC1918, link-local and the
 * CGNAT range Tailscale assigns — the same rule apps/terminal enforces, for the
 * same reason.
 */
export function isPrivateBindAddress(host: string): boolean {
  if (host === "127.0.0.1" || host === "::1") return true;
  const octets = host.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  // 100.64.0.0/10 — CGNAT, the range Tailscale assigns.
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function integerEnv(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function absolutePathEnv(name: string, fallback: string): string {
  const value = process.env[name] ?? fallback;
  if (!value.startsWith("/")) {
    throw new Error(`${name} must be an absolute path`);
  }
  return value;
}

function booleanEnv(name: string, fallback: boolean): boolean {
  const value = (process.env[name] ?? String(fallback)).trim().toLowerCase();
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be true or false`);
}

function optionalIntegerEnv(
  name: string,
  minimum: number,
  maximum: number,
): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function registryAddressEnv(name: string, fallback: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!/^[A-Za-z0-9.-]+:[1-9][0-9]{0,4}$/.test(value)) {
    throw new Error(`${name} must be host:port`);
  }
  return value;
}

function imageHandoffFromEnv(): ImageHandoffConfig {
  const mode = process.env.IMAGE_HANDOFF?.trim() || "docker-load";
  if (mode !== "docker-load" && mode !== "registry") {
    throw new Error("IMAGE_HANDOFF must be docker-load or registry");
  }
  return {
    mode,
    registryPushAddress: registryAddressEnv(
      "IMAGE_REGISTRY_PUSH_ADDRESS",
      DEFAULT_REGISTRY_PUSH_ADDRESS,
    ),
    registryPullAddress: registryAddressEnv(
      "IMAGE_REGISTRY_PULL_ADDRESS",
      DEFAULT_REGISTRY_PULL_ADDRESS,
    ),
  };
}

/** `off` disables the mirror; anything else must be an absolute path. */
function gitMirrorRootEnv(buildRoot: string): string | null {
  const raw = process.env.GIT_MIRROR_ROOT?.trim();
  if (raw === "off") return null;
  const root = absolutePathEnv("GIT_MIRROR_ROOT", "/srv/forge/git-mirrors");
  // The GC pass deletes whatever it finds under BUILD_ROOT that is older than a
  // build can be, which would be every mirror.
  const fromBuild = relative(buildRoot, root);
  if (
    fromBuild === "" ||
    (!fromBuild.startsWith("..") && !fromBuild.startsWith("/"))
  ) {
    throw new Error("GIT_MIRROR_ROOT must not be inside BUILD_ROOT");
  }
  return root;
}

function dockerNetworkEnv(): string {
  const value = process.env.DOCKER_NETWORK ?? "forge-apps";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value)) {
    throw new Error("DOCKER_NETWORK is not a valid docker network name");
  }
  return value;
}

function buildxBuilderEnv(): string {
  const value = process.env.BUILDX_BUILDER?.trim() || "forge";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value)) {
    throw new Error("BUILDX_BUILDER is not a valid buildx builder name");
  }
  return value;
}

function buildkitEndpointEnv(): string | null {
  const value = process.env.BUILDKIT_ENDPOINT?.trim();
  if (!value) return null;
  if (!value.startsWith("docker-container://")) {
    throw new Error(
      "BUILDKIT_ENDPOINT must use the docker-container:// transport",
    );
  }
  return value;
}

/**
 * Caddy's admin API is an unauthenticated remote-code-execution surface — it
 * loads arbitrary config, including handlers that execute. Caddy binds it to
 * loopback for that reason and so does this.
 */
function caddyAdminUrlEnv(): string {
  const raw = process.env.CADDY_ADMIN_URL ?? "http://127.0.0.1:2019";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("CADDY_ADMIN_URL must be an absolute URL");
  }
  if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") {
    throw new Error("CADDY_ADMIN_URL must point at loopback");
  }
  return parsed.toString().replace(/\/+$/, "");
}

function controlPlaneUrlEnv(): string {
  const raw = requiredEnv("CONTROL_PLANE_URL");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("CONTROL_PLANE_URL must be an absolute URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("CONTROL_PLANE_URL must be http or https");
  }
  // Trailing slashes make every downstream join ambiguous; normalise once here
  // rather than defensively at each call site.
  return parsed.toString().replace(/\/+$/, "");
}

export function agentConfigFromEnv(): AgentConfig {
  const bindAddress = requiredEnv("AGENT_BIND_ADDRESS");
  if (
    bindAddress === "0.0.0.0" ||
    bindAddress === "::" ||
    bindAddress === "*"
  ) {
    throw new Error("AGENT_BIND_ADDRESS must not be a wildcard address");
  }
  if (!isPrivateBindAddress(bindAddress)) {
    throw new Error(
      "AGENT_BIND_ADDRESS must be a loopback, private, link-local or CGNAT address",
    );
  }

  const token = requiredEnv("AGENT_TOKEN");
  if (token.length < 32) {
    throw new Error("AGENT_TOKEN must be at least 32 characters");
  }

  const buildMemoryLimitMb = integerEnv(
    "BUILD_MEMORY_LIMIT_MB",
    6_144,
    512,
    131_072,
  );
  const buildCgroupPath = absolutePathEnv(
    "BUILD_CGROUP_PATH",
    "/sys/fs/cgroup/forge.slice/forge-build.slice",
  );
  const limits = readCgroupLimits(buildCgroupPath);
  const derivedCapacity = resolveBuildCapacity({
    explicit: null,
    limits,
    buildMemoryLimitMb,
  }).derived;
  const buildCapacity = resolveBuildCapacity({
    explicit: optionalIntegerEnv(
      "MAX_CONCURRENT_BUILDS",
      1,
      capacityCeiling(derivedCapacity),
    ),
    limits,
    buildMemoryLimitMb,
  });
  const buildRoot = absolutePathEnv("BUILD_ROOT", "/srv/forge/builds");
  const maxInFlight = optionalIntegerEnv("MAX_IN_FLIGHT", 1, 256);
  if (maxInFlight !== null && maxInFlight < buildCapacity.capacity) {
    throw new Error("MAX_IN_FLIGHT must be at least the build capacity");
  }

  return {
    bindAddress,
    port: integerEnv("AGENT_PORT", 4_010, 1, 65_535),
    token,
    controlPlaneUrl: controlPlaneUrlEnv(),
    maxConcurrentBuilds: buildCapacity.capacity,
    buildCapacity,
    buildkitMaxParallelism: buildkitMaxParallelism(
      buildCapacity.capacity,
      limits,
    ),
    maxInFlight,
    buildCgroupPath,
    controlPlaneTimeoutMs: integerEnv(
      "CONTROL_PLANE_TIMEOUT_MS",
      10_000,
      1_000,
      120_000,
    ),
    controlPlaneTerminalTimeoutMs: integerEnv(
      "CONTROL_PLANE_TERMINAL_TIMEOUT_MS",
      30_000,
      1_000,
      300_000,
    ),
    gitMirrorRoot: gitMirrorRootEnv(buildRoot),
    gitMirrorKeepShas: integerEnv(
      "GIT_MIRROR_KEEP_SHAS",
      DEFAULT_MIRROR_KEEP_SHAS,
      1,
      1_000,
    ),
    imageHandoff: imageHandoffFromEnv(),
    imageRegistryContainer:
      process.env.IMAGE_REGISTRY_CONTAINER?.trim() || "forge-registry",
    claimPollMs: integerEnv("CLAIM_POLL_MS", 3_000, 250, 60_000),
    heartbeatMs: integerEnv("HEARTBEAT_MS", 30_000, 1_000, 300_000),
    buildRoot,
    logRoot: absolutePathEnv("LOG_ROOT", "/srv/forge/logs"),
    // Written by Caddy, read by this agent. Both run as `forge`, and the path
    // has to be in the Caddy unit's ReadWritePaths or every write fails.
    accessLogRoot: absolutePathEnv("ACCESS_LOG_ROOT", DEFAULT_ACCESS_LOG_ROOT),
    cacheRoot: absolutePathEnv("CACHE_ROOT", "/srv/forge/cache"),
    dockerSocket: absolutePathEnv("DOCKER_SOCKET", "/var/run/docker.sock"),
    dockerDataRoot: absolutePathEnv("DOCKER_DATA_ROOT", "/var/lib/docker"),
    buildxBuilder: buildxBuilderEnv(),
    buildkitEndpoint: buildkitEndpointEnv(),
    // Safe for the original HDD worker. The SSD migration opts out explicitly;
    // defaulting the other way would let an older agent.env overload the disk
    // as soon as a newer binary is deployed.
    serializeBunInstalls: booleanEnv("SERIALIZE_BUN_INSTALLS", true),
    // On by default: the whole-tree copy it replaces makes every install layer
    // a cache miss, which is a cost paid by every project on every build. It
    // fails loudly at install time rather than silently, and flipping this in
    // agent.env restores Nixpacks' own behaviour without a redeploy.
    scopeInstallCopy: booleanEnv("SCOPE_INSTALL_COPY", true),
    dockerNetwork: dockerNetworkEnv(),
    caddyAdminUrl: caddyAdminUrlEnv(),
    caddyListen: process.env.CADDY_LISTEN?.trim() || DEFAULT_LISTEN,
    caddyStatePath: absolutePathEnv(
      "CADDY_STATE_PATH",
      "/srv/forge/caddy/config.json",
    ),
    buildMemoryLimitMb,
    // Deliberately generous. Under-reserving here does not show up as a tidy
    // rejection — it shows up as the kernel picking something to kill while
    // every container is inside its own limit.
    memoryHeadroomMb: integerEnv("MEMORY_HEADROOM_MB", 1_024, 128, 131_072),
    healthPollMs: integerEnv("HEALTH_POLL_MS", 2_000, 250, 60_000),
    drainMs: integerEnv("CONTAINER_DRAIN_MS", 10_000, 0, 300_000),
    recoveryRegistryPrefix:
      process.env.RECOVERY_REGISTRY_PREFIX?.trim() ||
      "ghcr.io/denizlg24/forge-recovery",
    hostMutationLockPath: absolutePathEnv(
      "DR_HOST_MUTATION_LOCK_PATH",
      "/var/lib/deniz-dr/locks/forge.lock",
    ),
    rebootSentinelPath: absolutePathEnv(
      "REBOOT_SENTINEL_PATH",
      "/srv/forge/host-control/reboot-requested",
    ),
  };
}
