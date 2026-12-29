import { join } from "node:path";

export interface VivadoConfig {
  host: string;
  port: number;
  token: string;
  /** Jobs, projects, licence and state; the same tree `vivado-forge` uses. */
  root: string;
  toolsRoot: string;
  image: string;
  shellImage: string;
  /** The container whose network namespace carries the licensed address. */
  station: string;
  slice: string;
  cgroupRoot: string;
  jobMemory: string;
  jobCpus: number;
  reserveBytes: number;
  terminalIdleMs: number;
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

export function configFromEnv(env: Env = process.env): VivadoConfig {
  const host = env.VIVADO_HOST?.trim() || "127.0.0.1";
  if (!isAllowedListenHost(host)) {
    throw new Error("VIVADO_HOST must be loopback or a Tailscale address");
  }
  const token = env.VIVADO_TOKEN?.trim() ?? "";
  if (token.length < 32) {
    throw new Error("VIVADO_TOKEN must be at least 32 characters");
  }
  const notifyUrl = env.VIVADO_NOTIFY_URL?.trim();
  return {
    host,
    port: integer(env, "VIVADO_PORT", 4_014, 1, 65_535),
    token,
    root: env.VIVADO_ROOT?.trim() || "/mnt/build/vivado",
    toolsRoot: env.VIVADO_TOOLS?.trim() || "/opt/vivado",
    image: env.VIVADO_IMAGE?.trim() || "local/vivado:2026.2",
    shellImage: env.VIVADO_SHELL_IMAGE?.trim() || "local/vivado-shell:2026.2",
    station: env.VIVADO_STATION?.trim() || "vivado-station",
    slice: env.VIVADO_SLICE?.trim() || "vivado.slice",
    cgroupRoot: env.VIVADO_CGROUP_ROOT?.trim() || "/sys/fs/cgroup",
    jobMemory: env.VIVADO_JOB_MEMORY?.trim() || "10g",
    jobCpus: integer(env, "VIVADO_JOB_CPUS", 4, 1, 64),
    reserveBytes: integer(env, "VIVADO_RESERVE_GB", 12, 0, 1_000) * 1024 ** 3,
    terminalIdleMs:
      integer(env, "VIVADO_TERMINAL_IDLE_HOURS", 48, 1, 720) * 3_600_000,
    notify: notifyUrl ? { url: notifyUrl, token } : null,
  };
}

export interface Paths {
  jobs: string;
  projects: string;
  licenses: string;
  meta: string;
  shellHome: string;
  tclHome: string;
  /** One directory per open Tcl console. */
  tclWork: string;
  socketDir: string;
}

export function pathsFor(config: Pick<VivadoConfig, "root">): Paths {
  const at = (name: string) => join(config.root, name);
  return {
    jobs: at("jobs"),
    projects: at("projects"),
    licenses: at("licenses"),
    meta: at("meta"),
    shellHome: at("shell-home"),
    tclHome: at("tcl-home"),
    tclWork: at("tcl-work"),
    socketDir: at("socket"),
  };
}
