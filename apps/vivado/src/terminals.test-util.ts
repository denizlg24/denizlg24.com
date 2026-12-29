import { configFromEnv, pathsFor } from "./config";
import { type ContainerState, Containers } from "./containers";
import type { Exec, ExecResult } from "./exec";

const config = configFromEnv({ VIVADO_TOKEN: "t".repeat(32) });

class FakeTmuxContainers extends Containers {
  constructor(private readonly tmux: FakeTmux) {
    super(config, pathsFor(config), tmux.run);
  }

  override async ensureShell(): Promise<void> {}

  override async ensureTcl(): Promise<void> {}

  override async state(): Promise<ContainerState | null> {
    return { running: true, exitCode: 0, outOfMemory: false };
  }

  override async stop(name: string): Promise<void> {
    this.tmux.removed.push(name);
  }

  override async remove(name: string): Promise<void> {
    this.tmux.removed.push(name);
  }
}

/** The shell and Tcl containers in memory, and the tmux inside them. */
export class FakeTmux {
  readonly sessions = new Map<
    string,
    { container: string; directory: string | undefined }
  >();
  readonly removed: string[] = [];
  /** No command gets an answer. */
  down = false;

  readonly run: Exec = async (command) => {
    if (this.down) throw new Error("Cannot connect to the Docker daemon");
    const done = (code: number, stdout = ""): ExecResult => ({
      code,
      stdout,
      stderr: code === 0 ? "" : "refused",
    });
    const container =
      command.find((word) => /^vivado-(shell|tcl)$/.test(word)) ?? "";
    const after = (flag: string) => {
      const at = command.indexOf(flag);
      return at < 0 ? undefined : command[at + 1];
    };
    if (command.includes("new-session")) {
      const name = after("-s");
      if (name === undefined) return done(1);
      this.sessions.set(name, { container, directory: after("-c") });
      return done(0);
    }
    if (command.includes("kill-session")) {
      const name = after("-t")?.replace(/^=/, "") ?? "";
      return done(this.sessions.delete(name) ? 0 : 1);
    }
    if (command.includes("list-sessions")) {
      const now = Math.floor(Date.now() / 1000);
      const lines = [...this.sessions]
        .filter(([, session]) => session.container === container)
        .map(([name]) => `${name} ${now}\n`);
      return lines.length > 0 ? done(0, lines.join("")) : done(1);
    }
    return done(0);
  };

  readonly containers: Containers = new FakeTmuxContainers(this);
}
