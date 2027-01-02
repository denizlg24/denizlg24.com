import { join } from "node:path";

export interface HostJobsConfig {
  host: string;
  port: number;
  token: string;
  root: string;
  slice: string;
  cgroupRoot: string;
  cpus: number;
  memoryGb: number;
  /** Left to the rest of the host: no job starts into it. */
  reserveMemoryBytes: number;
  reserveDiskBytes: number;
  notify: { url: string; token: string } | null;
}

/** Loopback, or the range Tailscale assigns. */
export function isAllowedListenHost(host: string): boolean {
  if (host === "127.0.0.1" || host === "::1") return true;
  const octets = host.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }
  const [a = 0, b = 0] = octets;
  return a === 127 || (a === 100 && b >= 64 && b <= 127);
}

type Env = Record<string, string | undefined>;

function integer(
  env: Env,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = Number(env[name]?.trim() || fallback);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

export function configFromEnv(env: Env = process.env): HostJobsConfig {
  const host = env.HOST_JOBS_HOST?.trim() || "127.0.0.1";
  if (!isAllowedListenHost(host)) {
    throw new Error("HOST_JOBS_HOST must be loopback or a Tailscale address");
  }
  const token = env.HOST_JOBS_TOKEN?.trim() ?? "";
  if (token.length < 32) {
    throw new Error("HOST_JOBS_TOKEN must be at least 32 characters");
  }
  const notifyUrl = env.HOST_JOBS_NOTIFY_URL?.trim();
  return {
    host,
    port: integer(env, "HOST_JOBS_PORT", 4_015, 1, 65_535),
    token,
    root: env.HOST_JOBS_ROOT?.trim() || "/mnt/build/host-jobs",
    slice: "hostjobs.slice",
    cgroupRoot: env.HOST_JOBS_CGROUP_ROOT?.trim() || "/sys/fs/cgroup",
    cpus: integer(env, "HOST_JOBS_CPUS", 9, 1, 256),
    memoryGb: integer(env, "HOST_JOBS_MEMORY_GB", 26, 1, 4_096),
    reserveMemoryBytes:
      integer(env, "HOST_JOBS_RESERVE_MEMORY_GB", 6, 0, 1_000) * 1024 ** 3,
    reserveDiskBytes:
      integer(env, "HOST_JOBS_RESERVE_DISK_GB", 15, 0, 10_000) * 1024 ** 3,
    notify: notifyUrl ? { url: notifyUrl, token } : null,
  };
}

export interface Paths {
  jobs: string;
  workspaces: string;
  /** Deleted workspaces, until a unit of the jobs' user has emptied them. */
  trash: string;
  meta: string;
}

export function pathsFor(config: Pick<HostJobsConfig, "root">): Paths {
  const at = (name: string) => join(config.root, name);
  return {
    jobs: at("jobs"),
    workspaces: at("workspaces"),
    trash: at("trash"),
    meta: at("meta"),
  };
}
