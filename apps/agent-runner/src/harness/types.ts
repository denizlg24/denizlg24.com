import type { AgentUIMessage, ClaimedRun, RunHarness } from "@repo/schemas";

/** Where things are, as the container sees them. */
export interface HarnessPaths {
  /** The worktree, mounted at its host path. */
  worktree: string;
  /** The bare repository the worktree is linked to, at its host path. */
  mirror: string;
  out: string;
  context: string;
  findings: string;
  result: string;
}

export interface HarnessLaunch {
  run: ClaimedRun;
  paths: HarnessPaths;
  git: { mergeBase: string; head: string; baseTip: string };
  identity: { name: string; email: string };
}

export interface HarnessCommand {
  entrypoint: string;
  args: string[];
  /** Goes into the container through an env file; may hold the model credential. */
  env: Record<string, string>;
}

export interface HarnessOutcome {
  isError: boolean;
  subtype: string;
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  };
  totalCostUsd: number;
}

/** One line per finished agent turn; the runner counts them from the host. */
export const TURNS_FILE = ".turns";
/** The CLI's latest status JSON, rewritten as it changes. */
export const STATUS_FILE = ".status.json";

export interface HarnessSession {
  id: string;
  /** Shell glob of the session file, as the container sees it. */
  glob: string;
}

/** Turns a harness's session transcript into messages, incrementally. */
export interface HarnessStream {
  push(chunk: string): void;
  end(): void;
  takeDirty(): AgentUIMessage[];
  notice(level: "info" | "warning", text: string): void;
  outcome(totalCostUsd: number): HarnessOutcome | null;
}

/**
 * One coding agent CLI. Claude Code is the only one; anything else (Codex)
 * would be another implementation of this, not branches in the runner.
 */
export interface HarnessAdapter {
  readonly harness: RunHarness;
  /** The CLI version baked into the runtime image. */
  readonly version: string;
  command(launch: HarnessLaunch): HarnessCommand;
  /** Derived from the run id alone, so a re-attached supervisor finds it. */
  session(runId: string): HarnessSession;
  /** Total cost from the contents of `STATUS_FILE`; 0 when unreadable. */
  costFrom(status: string): number;
  stream(): HarnessStream;
}

export class HarnessConfigError extends Error {}
