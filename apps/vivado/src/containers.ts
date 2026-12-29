import type { Paths, VivadoConfig } from "./config";
import { EGRESS_NETWORK, ensureEgress } from "./egress";
import { AgentError } from "./errors";
import type { Exec } from "./exec";
import { execOk } from "./exec";
import { installedVersion } from "./installation";

const TOOLS_MOUNT = "/tools/AMD";
export const SHELL_CONTAINER = "vivado-shell";
export const TCL_CONTAINER = "vivado-tcl";
export const DESKTOP_CONTAINER = "vivado-gui";

export function jobContainer(id: string): string {
  return `vivado-${id}`;
}

export interface ContainerState {
  running: boolean;
  exitCode: number;
  outOfMemory: boolean;
}

const NOT_COPIED = [
  ".git",
  ".Xil",
  "node_modules",
  "xsim.dir",
  "*.runs",
  "*.cache",
  "*.sim",
  "*.hw",
  "*.jou",
  "*.str",
  "/results",
];

export class Containers {
  private shell: Promise<void> | null = null;
  private egressApplied = false;

  constructor(
    private readonly config: VivadoConfig,
    private readonly paths: Paths,
    private readonly run: Exec,
  ) {}

  private hardening(memory: string, cpus: number): string[] {
    return [
      `--cgroup-parent=${this.config.slice}`,
      `--memory=${memory}`,
      `--memory-swap=${memory}`,
      `--cpus=${cpus}`,
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--init",
      "--log-driver=none",
      "--pids-limit=2048",
      "--shm-size=1g",
      "--ulimit",
      "nofile=65536:65536",
    ];
  }

  /**
   * The station's namespace carries the address the licence is bound to and
   * has no route out, so a design's Tcl has neither the Internet nor the host.
   */
  private licensed(): string[] {
    const version = installedVersion(this.config.toolsRoot);
    if (!version) {
      throw new AgentError(503, "NOT_INSTALLED", "Vivado is not installed");
    }
    return [
      `--network=container:${this.config.station}`,
      "-v",
      `${this.paths.licenses}:/licenses:ro`,
      "-e",
      "XILINXD_LICENSE_FILE=/licenses/Xilinx.lic",
      "-v",
      `${this.config.toolsRoot}:${TOOLS_MOUNT}:ro`,
      "-e",
      `PATH=${TOOLS_MOUNT}/${version}/Vivado/bin:/usr/local/bin:/usr/bin:/bin`,
    ];
  }

  /**
   * Detached, with the log written from inside, so a release of this daemon
   * neither stops the job nor loses its output.
   */
  async startJob(options: {
    id: string;
    directory: string;
    cwd: string;
    command: readonly string[];
  }): Promise<void> {
    const { id, directory, cwd, command } = options;
    await execOk(this.run, [
      "docker",
      "run",
      "-d",
      "--name",
      jobContainer(id),
      ...this.hardening(this.config.jobMemory, this.config.jobCpus),
      ...this.licensed(),
      "-v",
      `${directory}/work:/work`,
      "-v",
      `${directory}/home:/home/ubuntu`,
      "-v",
      `${directory}/script:/run/job:ro`,
      "-v",
      `${directory}/log:/run/log`,
      "-w",
      cwd ? `/work/${cwd}` : "/work",
      this.config.image,
      "bash",
      "-c",
      'exec "$@" >>/run/log 2>&1 </dev/null',
      "job",
      ...command,
    ]);
  }

  async state(name: string): Promise<ContainerState | null> {
    const result = await this.run([
      "docker",
      "container",
      "inspect",
      "--format",
      "{{.State.Running}} {{.State.ExitCode}} {{.State.OOMKilled}}",
      name,
    ]);
    if (result.code !== 0) {
      if (/no such container/i.test(result.stderr)) return null;
      throw new Error(`docker inspect: ${result.stderr.trim().slice(-500)}`);
    }
    const [running, exitCode, outOfMemory] = result.stdout.trim().split(" ");
    return {
      running: running === "true",
      exitCode: Number(exitCode),
      outOfMemory: outOfMemory === "true",
    };
  }

  async stop(name: string): Promise<void> {
    await this.run(["docker", "stop", "-t", "5", name]);
  }

  async remove(name: string): Promise<void> {
    await this.run(["docker", "rm", "-f", name]);
  }

  async listParts(script: string): Promise<string> {
    return execOk(
      this.run,
      [
        "docker",
        "run",
        "--rm",
        "-i",
        ...this.hardening("4g", 2).filter((flag) => !/log-driver/.test(flag)),
        ...this.licensed(),
        "-w",
        "/tmp",
        this.config.image,
        "vivado",
        "-mode",
        "tcl",
        "-nojournal",
        "-nolog",
        "-notrace",
      ],
      { stdin: script, timeoutMs: 180_000 },
    );
  }

  /**
   * Copied inside a container: the shell can swap a project for a symlink at
   * any moment, and there it leads nowhere but into the other projects.
   */
  async snapshot(projectId: string, destination: string): Promise<void> {
    await execOk(
      this.run,
      [
        "docker",
        "run",
        "--rm",
        ...this.hardening("2g", 2),
        "--network=none",
        "-v",
        `${this.paths.projects}:/from:ro`,
        "-v",
        `${destination}:/to`,
        this.config.shellImage,
        "rsync",
        "-a",
        "--no-devices",
        "--no-specials",
        ...NOT_COPIED.map((pattern) => `--exclude=${pattern}`),
        `/from/${projectId}/`,
        "/to/",
      ],
      { timeoutMs: 10 * 60_000 },
    );
  }

  /** Bash with git and the Internet. No licence, tools or Docker inside. */
  ensureShell(): Promise<void> {
    this.shell ??= this.startShell().finally(() => {
      this.shell = null;
    });
    return this.shell;
  }

  private async startShell(): Promise<void> {
    const state = await this.state(SHELL_CONTAINER);
    if (state?.running && this.egressApplied) return;
    await ensureEgress(this.run, this.config.shellImage);
    this.egressApplied = true;
    if (state?.running) return;
    if (state) await this.remove(SHELL_CONTAINER);
    await this.startIdle(SHELL_CONTAINER, [
      ...this.hardening("4g", 4),
      `--network=${EGRESS_NETWORK}`,
      // The host's own resolver is on the blocked side.
      "--dns=1.1.1.1",
      "--dns=9.9.9.9",
      "--hostname=vivado",
      "-v",
      `${this.paths.shellHome}:/home/ubuntu`,
      "-v",
      `${this.paths.projects}:/work`,
      "-v",
      `${this.paths.socketDir}:/run/vivado:ro`,
    ]);
  }

  /**
   * Vivado's console: licensed, and offline like a job. It works on copies. A
   * directory shared with the shell would be a way out: a socket in it, or a
   * git hook the shell would run.
   */
  async ensureTcl(): Promise<void> {
    const state = await this.state(TCL_CONTAINER);
    if (state?.running) return;
    if (state) await this.remove(TCL_CONTAINER);
    await this.startIdle(TCL_CONTAINER, [
      ...this.hardening(this.config.jobMemory, this.config.jobCpus),
      ...this.licensed(),
      "-v",
      `${this.paths.tclHome}:/home/ubuntu`,
      "-v",
      `${this.paths.tclWork}:/work`,
      "-v",
      `${this.paths.jobs}:/jobs:ro`,
    ]);
  }

  private async startIdle(name: string, options: string[]): Promise<void> {
    const result = await this.run([
      "docker",
      "run",
      "-d",
      "--name",
      name,
      ...options,
      "-w",
      "/work",
      this.config.shellImage,
      "sleep",
      "infinity",
    ]);
    // Two first requests can race to create it; the loser uses the winner's.
    if (result.code !== 0 && !/already in use/i.test(result.stderr)) {
      throw new Error(`docker run: ${result.stderr.trim().slice(-500)}`);
    }
  }
}
