import { createHash } from "node:crypto";
import {
  type ClaimedRun,
  CODING_RUN_MAX_TOOL_OUTPUT_CHARS,
  type SprintSlotKind,
} from "@repo/schemas";
import { ClaudeSessionMapper } from "@repo/utils/claude-session";
import { z } from "zod";
import type { RunnerConfig } from "../config";
import customPrompt from "../prompts/custom.md" with { type: "text" };
import fixReviewPrompt from "../prompts/fix-review.md" with { type: "text" };
import implementPrompt from "../prompts/implement.md" with { type: "text" };
import incidentFixPrompt from "../prompts/incident-fix.md" with {
  type: "text",
};
import releasePrompt from "../prompts/release.md" with { type: "text" };
import reviewPrompt from "../prompts/review.md" with { type: "text" };
import {
  type HarnessAdapter,
  type HarnessCommand,
  HarnessConfigError,
  type HarnessLaunch,
  type HarnessPaths,
  type HarnessSession,
  type HarnessStream,
  STATUS_FILE,
  TURNS_FILE,
} from "./types";

/** Must equal the runtime image's `CLAUDE_CODE_VERSION`. */
export const CLAUDE_CODE_VERSION = "2.1.317";

export const KIND_PREAMBLES: Record<SprintSlotKind, string> = {
  implement: implementPrompt,
  review: reviewPrompt,
  "fix-review": fixReviewPrompt,
  release: releasePrompt,
  custom: customPrompt,
  "incident-fix": incidentFixPrompt,
};

const DEFAULT_TASKS: Record<SprintSlotKind, string> = {
  implement: "Implement the sprint goal.",
  review: "Review the sprint branch.",
  "fix-review": "Address the latest review's findings.",
  release: "Prepare the release.",
  custom: "",
  "incident-fix": "Fix the incident.",
};

export function buildPrompt(launch: HarnessLaunch): string {
  const { run, paths } = launch;
  const task = run.slot.task.trim() || DEFAULT_TASKS[run.slot.kind];
  const lines = [
    `# ${run.slot.title}`,
    "",
    task,
    "",
    `Sprint context: ${paths.context}`,
  ];
  if (run.slot.kind === "fix-review") {
    lines.push(`Review findings: ${paths.findings}`);
  }
  lines.push(`Write your result to ${paths.result} before you finish.`);
  return lines.join("\n");
}

/** A v4-shaped UUID that is a pure function of the run id. */
export function sessionIdFor(runId: string): string {
  const bytes = createHash("sha256").update(runId).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

const HOME = "/tmp/home";

const STATUS_LINE = `input=$(cat); printf %s "$input" > "$SPRINT_OUT/${STATUS_FILE}.tmp" && mv "$SPRINT_OUT/${STATUS_FILE}.tmp" "$SPRINT_OUT/${STATUS_FILE}"; printf %s "$input" | jq -r '"\\(.model.display_name // "claude") $\\(.cost.total_cost_usd // 0)"'`;

/** The turn log, the statusLine and the dialogs flag: how the runner sees the CLI. */
export function buildSettings(): string {
  const log = (event: string) => [
    {
      hooks: [
        {
          type: "command",
          command: `echo ${event} >> "$SPRINT_OUT/${TURNS_FILE}"`,
        },
      ],
    },
  ];
  return JSON.stringify({
    hooks: { UserPromptSubmit: log("prompt"), Stop: log("stop") },
    statusLine: { type: "command", command: STATUS_LINE },
    skipDangerousModePermissionPrompt: true,
  });
}

/**
 * Pre-accepts onboarding, the bypass-permissions warning and the trust dialog,
 * none of which anyone is there to click through. A linked worktree's committed
 * permission rules are trusted through its main repository, so both are named.
 */
export function buildSeed(
  paths: Pick<HarnessPaths, "worktree" | "mirror">,
): string {
  const trusted = {
    hasTrustDialogAccepted: true,
    hasCompletedProjectOnboarding: true,
  };
  return JSON.stringify({
    hasCompletedOnboarding: true,
    bypassPermissionsModeAccepted: true,
    theme: "dark",
    projects: {
      [paths.worktree]: trusted,
      [paths.mirror]: trusted,
    },
  });
}

const ENTRY_SCRIPT =
  'mkdir -p "$HOME" && printf %s "$CLAUDE_SEED" > "$HOME/.claude.json" && unset CLAUDE_SEED && exec claude "$@"';

const statusSchema = z.object({
  cost: z.object({ total_cost_usd: z.number().finite().nonnegative() }),
});

export function buildSystemPrompt(run: ClaimedRun): string {
  const preamble = KIND_PREAMBLES[run.slot.kind].trim();
  const instructions = run.config.instructions.trim();
  return instructions
    ? `${preamble}\n\n## Instructions for this run\n\n${instructions}`
    : preamble;
}

/** Claude Code's floor for `CLAUDE_CODE_AUTO_COMPACT_WINDOW`; the engine has 128K. */
const LOCAL_CONTEXT_TOKENS = "100000";

/**
 * Claude Code against one slow local model. Every alias names it, or the
 * background calls ask the gateway for a Claude model and get a 404. The
 * attribution line changes per request, which would throw away the engine's
 * prompt cache and cost minutes a turn.
 */
function localModelEnv(model: string): Record<string, string> {
  return {
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: LOCAL_CONTEXT_TOKENS,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: LOCAL_CONTEXT_TOKENS,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8192",
    CLAUDE_CODE_ATTRIBUTION_HEADER: "0",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
    API_TIMEOUT_MS: "1800000",
    API_FORCE_IDLE_TIMEOUT: "0",
  };
}

/**
 * Only the credential the slot chose enters the container. The other one is
 * absent, not empty: Claude Code reads an empty `CLAUDE_CODE_OAUTH_TOKEN` as
 * set on some paths.
 */
export function credentialEnv(
  run: ClaimedRun,
  credentials: RunnerConfig["credentials"],
): Record<string, string> {
  if (run.slot.kind === "incident-fix" && run.config.credential !== "local") {
    throw new HarnessConfigError(
      "An incident fix reads untrusted text and only runs on the local credential",
    );
  }
  if (run.config.credential === "local") {
    if (!credentials.localKey || !credentials.localBaseUrl) {
      throw new HarnessConfigError(
        "This slot uses the local credential and LLM_GATEWAY_API_KEY is not set",
      );
    }
    return {
      ANTHROPIC_BASE_URL: credentials.localBaseUrl,
      ANTHROPIC_AUTH_TOKEN: credentials.localKey,
      ...localModelEnv(run.config.model),
    };
  }
  if (run.config.credential === "subscription") {
    if (!credentials.subscriptionToken) {
      throw new HarnessConfigError(
        "This slot uses the subscription credential and CLAUDE_CODE_OAUTH_TOKEN is not set",
      );
    }
    return { CLAUDE_CODE_OAUTH_TOKEN: credentials.subscriptionToken };
  }
  if (!credentials.gatewayKey) {
    throw new HarnessConfigError(
      "This slot uses the gateway credential and AI_GATEWAY_API_KEY is not set",
    );
  }
  return {
    ANTHROPIC_BASE_URL: credentials.gatewayBaseUrl,
    ANTHROPIC_AUTH_TOKEN: credentials.gatewayKey,
  };
}

export class ClaudeCodeHarness implements HarnessAdapter {
  readonly harness = "claude-code" as const;
  readonly version = CLAUDE_CODE_VERSION;

  constructor(private readonly credentials: RunnerConfig["credentials"]) {}

  command(launch: HarnessLaunch): HarnessCommand {
    const { run, paths, git, identity } = launch;
    return {
      entrypoint: "/bin/sh",
      args: [
        "-c",
        ENTRY_SCRIPT,
        "claude",
        buildPrompt(launch),
        "--session-id",
        sessionIdFor(run.runId),
        "--settings",
        buildSettings(),
        "--model",
        run.config.model,
        "--effort",
        run.config.effort,
        "--permission-mode",
        run.config.permissionMode,
        // A committed .mcp.json would stop the run at an approval dialog.
        "--strict-mcp-config",
        "--append-system-prompt",
        buildSystemPrompt(run),
      ],
      env: {
        HOME,
        CLAUDE_SEED: buildSeed(paths),
        SPRINT_OUT: paths.out,
        SPRINT_MERGE_BASE: git.mergeBase,
        SPRINT_BASE_SHA: git.head,
        SPRINT_BASE_BRANCH: run.sprint.baseBranch,
        SPRINT_BRANCH: run.sprint.branch,
        GIT_AUTHOR_NAME: identity.name,
        GIT_AUTHOR_EMAIL: identity.email,
        GIT_COMMITTER_NAME: identity.name,
        GIT_COMMITTER_EMAIL: identity.email,
        // The repository's pre-commit hook typechecks and tests the whole
        // monorepo. Under gVisor beside a build it froze a run for its last
        // two and a half hours (2026-11-23), uncommitted. The agent runs the
        // checks for what it touched; CI runs the rest.
        HUSKY: "0",
        DISABLE_AUTOUPDATER: "1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
        ...credentialEnv(run, this.credentials),
      },
    };
  }

  session(runId: string): HarnessSession {
    const id = sessionIdFor(runId);
    return { id, glob: `${HOME}/.claude/projects/*/${id}.jsonl` };
  }

  costFrom(status: string): number {
    let json: unknown;
    try {
      json = JSON.parse(status);
    } catch {
      return 0;
    }
    const parsed = statusSchema.safeParse(json);
    return parsed.success ? parsed.data.cost.total_cost_usd : 0;
  }

  stream(): HarnessStream {
    const mapper = new ClaudeSessionMapper({
      maxToolOutputChars: CODING_RUN_MAX_TOOL_OUTPUT_CHARS,
    });
    return {
      push: (chunk) => mapper.push(chunk),
      end: () => mapper.end(),
      takeDirty: () => mapper.takeDirty(),
      notice: (level, text) => mapper.notice(level, text),
      outcome: (totalCostUsd) => mapper.outcome(totalCostUsd),
    };
  }
}
