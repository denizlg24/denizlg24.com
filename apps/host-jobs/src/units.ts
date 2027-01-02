import { constants } from "node:fs";
import { mkdir, open, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  HOST_JOB_TERMINAL,
  type HostJobUsage,
  hostJobIdSchema,
} from "@repo/schemas/cloud";
import { type Exec, execOk } from "./exec";
import { isMissing } from "./files";

const COMMAND_MS = 60_000;

export interface Limits {
  cpus: number;
  memoryGb: number;
  weight: number;
}

/** What `ExecStopPost` was told about the end of the unit. */
export interface UnitEnd {
  result: string;
  /** Null when a signal ended it. */
  exitCode: number | null;
  signal: string | null;
  outOfMemory: boolean;
  cpuSeconds: number;
  memoryPeakBytes: number;
  /** systemd was asked to stop it, by the daemon or by a shutdown. */
  stopped: boolean;
}

export interface UnitScript {
  id: string;
  cwd: string;
  command: string;
  interactive: boolean;
}

const END =
  /^(\S+) (exited(?= \d{1,3} )|killed|dumped|none) (\w{1,20}) (\d{1,15}) (\d{1,15}) (\d{1,15}) (yes|no)\n?$/;

const shellWord = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * `host-job@<id>.service`, as `infra/host-jobs` defines it. The sandbox and
 * the user are fixed there; only the limits and the script come from here.
 */
export class Units {
  constructor(
    private readonly options: {
      jobsRoot: string;
      cgroupRoot: string;
      slice: string;
      run: Exec;
    },
  ) {}

  private unit(id: string): string {
    return `host-job@${hostJobIdSchema.parse(id)}.service`;
  }

  private systemctl(...args: string[]): Promise<string> {
    return execOk(
      this.options.run,
      ["systemctl", "--no-ask-password", ...args],
      { timeoutMs: COMMAND_MS },
    );
  }

  /** Once Forge goes down nothing may start. */
  async hostStopping(): Promise<boolean> {
    const { stdout } = await this.options.run(
      ["systemctl", "is-system-running"],
      { timeoutMs: COMMAND_MS },
    );
    return stdout.trim() === "stopping";
  }

  async start(script: UnitScript, limits: Limits): Promise<void> {
    const directory = join(this.options.jobsRoot, script.id);
    await mkdir(join(directory, "out"), { recursive: true, mode: 0o770 });
    for (const name of ["ended", "stopping"]) {
      await rm(join(directory, "out", name), { recursive: true, force: true });
    }
    await rm(join(directory, "input"), { force: true });
    if (script.interactive) {
      await execOk(this.options.run, [
        "mkfifo",
        "-m",
        "0660",
        join(directory, "input"),
      ]);
    }
    await writeFile(
      join(directory, "start"),
      [
        `cd -- ${shellWord(script.cwd)} || exit 125`,
        ...(script.interactive
          ? [
              `stty cols ${HOST_JOB_TERMINAL.cols} rows ${HOST_JOB_TERMINAL.rows}`,
            ]
          : []),
        script.command,
        "",
      ].join("\n"),
      { mode: 0o640 },
    );
    await writeFile(join(directory, "log"), "", { flag: "a", mode: 0o660 });
    await this.setLimits(script.id, limits);
    await this.systemctl("start", this.unit(script.id));
  }

  async setLimits(id: string, limits: Limits): Promise<void> {
    await this.systemctl(
      "set-property",
      "--runtime",
      this.unit(id),
      `CPUQuota=${limits.cpus * 100}%`,
      `CPUWeight=${limits.weight}`,
      `MemoryMax=${limits.memoryGb}G`,
    );
  }

  /** Which of them still run, their last `ExecStopPost` included. */
  async active(ids: readonly string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (ids.length === 0) return found;
    const text = await this.systemctl(
      "show",
      "--property=Id,ActiveState",
      ...ids.map((id) => this.unit(id)),
    );
    for (const block of text.trim().split(/\n\n+/)) {
      const fields = new Map(
        block.split("\n").map((line) => {
          const at = line.indexOf("=");
          return [line.slice(0, at), line.slice(at + 1)] as const;
        }),
      );
      const id = /^host-job@([a-f0-9]{32})\.service$/.exec(
        fields.get("Id") ?? "",
      )?.[1];
      const state = fields.get("ActiveState");
      if (id && state !== "inactive" && state !== "failed") found.add(id);
    }
    return found;
  }

  /** Null when the unit never reported: Forge lost power under it. */
  async end(id: string): Promise<UnitEnd | null> {
    const text = await this.report(id);
    if (text === null) return null;
    const [, result = "unreadable", code, status = "", oom, usec, peak, stop] =
      END.exec(text) ?? [];
    return {
      result,
      exitCode: code === "exited" ? Number(status) : null,
      signal: code === "killed" || code === "dumped" ? status : null,
      outOfMemory: Number(oom ?? 0) > 0,
      cpuSeconds: Number(usec ?? 0) / 1e6,
      memoryPeakBytes: Number(peak ?? 0),
      stopped: stop === "yes",
    };
  }

  /** The job can write there too, so it may be a pipe, a link or endless. */
  private async report(id: string): Promise<string | null> {
    const path = join(this.options.jobsRoot, id, "out", "ended");
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
    try {
      const handle = await open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      try {
        const stat = await handle.stat();
        return stat.isFile() && stat.size < 1_000
          ? await handle.readFile("utf8")
          : "";
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (isMissing(error)) return null;
      return "";
    }
  }

  /** Returns at once; the unit has 30 s before it is killed. */
  stop(id: string): Promise<string> {
    return this.systemctl("stop", "--no-block", this.unit(id));
  }

  /**
   * To every process of the job. Pausing is SIGSTOP and not `systemctl freeze`:
   * systemd does not tell polkit which unit a freeze is for.
   */
  signal(id: string, signal: "SIGINT" | "SIGSTOP" | "SIGCONT") {
    return this.systemctl("kill", `--signal=${signal}`, this.unit(id));
  }

  /** Cumulative; null once the cgroup is gone. */
  async usage(id: string): Promise<Omit<HostJobUsage, "cpus"> | null> {
    const { cgroupRoot, slice } = this.options;
    const read = (name: string) =>
      readFile(join(cgroupRoot, slice, this.unit(id), name), "utf8");
    try {
      const [cpu, memory, peak] = await Promise.all([
        read("cpu.stat"),
        read("memory.current"),
        read("memory.peak"),
      ]);
      return {
        cpuSeconds: Number(/^usage_usec (\d+)$/m.exec(cpu)?.[1] ?? 0) / 1e6,
        memoryBytes: Number(memory),
        memoryPeakBytes: Number(peak),
      };
    } catch {
      return null;
    }
  }
}
