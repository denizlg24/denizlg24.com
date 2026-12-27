import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { readTurnLog } from "../finish";
import { claimedRun } from "../test-fixtures";
import {
  buildPrompt,
  buildSystemPrompt,
  ClaudeCodeHarness,
  credentialEnv,
} from "./claude-code";
import { HarnessConfigError, type HarnessLaunch } from "./types";

const credentials = {
  subscriptionToken: "sk-ant-oat01-subscription",
  gatewayKey: "vck_gateway",
  gatewayBaseUrl: "https://ai-gateway.vercel.sh",
};

const WORKTREE = "/mnt/storage/agent-runs/worktrees/denizlg24/sprint-e2e/run";
const MIRROR = "/mnt/build/agent-runs/mirrors/denizlg24/sprint-e2e.git";

function launch(
  overrides: Parameters<typeof claimedRun>[0] = {},
): HarnessLaunch {
  return {
    run: claimedRun(overrides),
    paths: {
      worktree: WORKTREE,
      mirror: MIRROR,
      out: "/out",
      context: "/out/context/SPRINT.md",
      findings: "/out/context/findings.json",
      result: "/out/result.json",
    },
    git: {
      mergeBase: "a".repeat(40),
      head: "b".repeat(40),
      baseTip: "c".repeat(40),
    },
    identity: { name: "Sprint Agent", email: "sprint@denizlg24.com" },
  };
}

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const hookEntries = z
  .array(
    z.object({
      hooks: z
        .array(z.object({ type: z.literal("command"), command: z.string() }))
        .min(1),
    }),
  )
  .min(1);

/** Claude Code's `--settings` shape for the things the runner relies on. */
const settingsSchema = z.object({
  hooks: z.object({
    UserPromptSubmit: hookEntries,
    Stop: hookEntries,
  }),
  statusLine: z.object({
    type: z.literal("command"),
    command: z.string().min(1),
  }),
});

const seedSchema = z.object({
  hasCompletedOnboarding: z.literal(true),
  bypassPermissionsModeAccepted: z.literal(true),
  projects: z.record(
    z.string(),
    z.object({ hasTrustDialogAccepted: z.boolean() }).loose(),
  ),
});

function trustedPaths(env: Record<string, string>): string[] {
  const seed = seedSchema.parse(JSON.parse(env.CLAUDE_SEED ?? ""));
  return Object.entries(seed.projects)
    .filter(([, project]) => project.hasTrustDialogAccepted)
    .map(([path]) => path)
    .sort();
}

function settingsOf(args: string[]) {
  const raw = flag(args, "--settings");
  if (raw === undefined) throw new Error("no --settings flag");
  return settingsSchema.parse(JSON.parse(raw));
}

let scratch = "";

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "agent-runner-harness-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

/**
 * Runs the command's entrypoint the way `docker run --entrypoint … <args>`
 * would, with a `claude` on PATH that records the argv it was exec'd with.
 */
async function runEntrypoint(command: {
  entrypoint: string;
  args: string[];
  env: Record<string, string>;
}) {
  const home = join(scratch, "home");
  const bin = join(scratch, "bin");
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  const argsOut = join(scratch, "claude-args");
  const fake = join(bin, "claude");
  await writeFile(
    fake,
    '#!/bin/sh\nfor a in "$@"; do printf \'%s\\0\' "$a"; done > "$ARGS_OUT"\n',
  );
  await chmod(fake, 0o755);
  const result = Bun.spawnSync([command.entrypoint, ...command.args], {
    env: {
      ...command.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      ARGS_OUT: argsOut,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const argv = (await readFile(argsOut, "utf8").catch(() => ""))
    .split("\0")
    .slice(0, -1);
  const seeded = await readFile(join(home, ".claude.json"), "utf8").catch(
    () => null,
  );
  return {
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    argv,
    seeded,
  };
}

function configured(config: Partial<HarnessLaunch["run"]["config"]>) {
  const base = launch();
  return {
    ...base,
    run: { ...base.run, config: { ...base.run.config, ...config } },
  };
}

describe("ClaudeCodeHarness.command: the interactive CLI", () => {
  test("is not headless: no -p and no --output-format", () => {
    const { args } = new ClaudeCodeHarness(credentials).command(launch());
    expect(args).not.toContain("-p");
    expect(args).not.toContain("--print");
    expect(args).not.toContain("--output-format");
    expect(args.some((arg) => arg.startsWith("--output-format="))).toBe(false);
  });

  test("never passes --bare", () => {
    const { args } = new ClaudeCodeHarness(credentials).command(launch());
    expect(args).not.toContain("--bare");
  });

  test("carries the run's model, effort, permission mode and system prompt", () => {
    const run = configured({
      model: "sonnet",
      effort: "xhigh",
      permissionMode: "acceptEdits",
      instructions: "Prefer small diffs.",
    });
    const { args } = new ClaudeCodeHarness(credentials).command(run);
    expect(flag(args, "--model")).toBe("sonnet");
    expect(flag(args, "--effort")).toBe("xhigh");
    expect(flag(args, "--permission-mode")).toBe("acceptEdits");
    expect(flag(args, "--append-system-prompt")).toBe(
      buildSystemPrompt(run.run),
    );
  });

  test("keeps the run's environment", () => {
    const { env } = new ClaudeCodeHarness(credentials).command(launch());
    expect(env.HOME).toBe("/tmp/home");
    expect(env.SPRINT_OUT).toBe("/out");
    expect(env.SPRINT_MERGE_BASE).toBe("a".repeat(40));
    expect(env.GIT_AUTHOR_EMAIL).toBe("sprint@denizlg24.com");
    expect(env.HUSKY).toBe("0");
  });

  test("the entrypoint seeds $HOME/.claude.json from CLAUDE_SEED, then execs claude", async () => {
    const command = new ClaudeCodeHarness(credentials).command(launch());
    const ran = await runEntrypoint(command);
    expect(ran.stderr).toBe("");
    expect(ran.exitCode).toBe(0);
    expect(ran.seeded).not.toBeNull();
    expect(JSON.parse(ran.seeded ?? "null")).toEqual(
      JSON.parse(command.env.CLAUDE_SEED ?? "null"),
    );
    expect(ran.argv.length).toBeGreaterThan(0);
  });

  test("claude gets the task prompt as its first message, with the flags", async () => {
    const harness = new ClaudeCodeHarness(credentials);
    const run = launch();
    const ran = await runEntrypoint(harness.command(run));
    expect(ran.argv).toContain(buildPrompt(run));
    expect(ran.argv).not.toContain("-p");
    expect(ran.argv).not.toContain("--output-format");
    expect(flag(ran.argv, "--session-id")).toBe(
      harness.session(run.run.runId).id,
    );
    expect(flag(ran.argv, "--model")).toBe(run.run.config.model);
    expect(flag(ran.argv, "--append-system-prompt")).toBe(
      buildSystemPrompt(run.run),
    );
    expect(() => settingsOf(ran.argv)).not.toThrow();
  });

  test("the prompt is not mistaken for a flag's value", async () => {
    const harness = new ClaudeCodeHarness(credentials);
    const run = launch();
    const ran = await runEntrypoint(harness.command(run));
    const prompt = buildPrompt(run);
    const at = ran.argv.indexOf(prompt);
    expect(at).toBeGreaterThanOrEqual(0);
    const before = ran.argv[at - 1];
    const valueFlags = [
      "--model",
      "--effort",
      "--permission-mode",
      "--append-system-prompt",
      "--settings",
      "--session-id",
    ];
    expect(before === undefined || !valueFlags.includes(before)).toBe(true);
  });

  test("the prompt is claude's first argument, before any flag", async () => {
    const run = launch();
    const ran = await runEntrypoint(
      new ClaudeCodeHarness(credentials).command(run),
    );
    expect(ran.argv[0]).toBe(buildPrompt(run));
  });

  test("ignores the repository's MCP servers and names none of its own", async () => {
    const command = new ClaudeCodeHarness(credentials).command(launch());
    const ran = await runEntrypoint(command);
    for (const args of [command.args, ran.argv]) {
      expect(args.filter((arg) => arg === "--strict-mcp-config")).toHaveLength(
        1,
      );
      expect(args.filter((arg) => /^--mcp-config(=|$)/.test(arg))).toEqual([]);
    }
  });
});

describe("ClaudeCodeHarness: session id", () => {
  test("is a v4-shaped UUID passed as --session-id, matching session(runId)", () => {
    const harness = new ClaudeCodeHarness(credentials);
    const run = launch();
    const { args } = harness.command(run);
    const id = flag(args, "--session-id");
    expect(id).toMatch(UUID_V4);
    expect(id).toBe(harness.session(run.run.runId).id);
  });

  test("is the same for the same run id, across harness instances", () => {
    const a = new ClaudeCodeHarness(credentials).session(
      "6720f0a1b2c3d4e5f6a7b8c9",
    );
    const b = new ClaudeCodeHarness(credentials).session(
      "6720f0a1b2c3d4e5f6a7b8c9",
    );
    expect(a.id).toBe(b.id);
    const first = flag(
      new ClaudeCodeHarness(credentials).command(launch()).args,
      "--session-id",
    );
    const second = flag(
      new ClaudeCodeHarness(credentials).command(launch()).args,
      "--session-id",
    );
    expect(first).toBe(second);
  });

  test("differs across run ids", () => {
    const harness = new ClaudeCodeHarness(credentials);
    const ids = new Set(
      [
        "6720f0a1b2c3d4e5f6a7b8c9",
        "6720f0a1b2c3d4e5f6a7b8ca",
        "6720f0a1b2c3d4e5f6a7b8cb",
        "000000000000000000000000",
      ].map((runId) => harness.session(runId).id),
    );
    expect(ids.size).toBe(4);
    const other = launch({ runId: "6720f0a1b2c3d4e5f6a7b8ca" });
    expect(flag(harness.command(other).args, "--session-id")).toBe(
      harness.session("6720f0a1b2c3d4e5f6a7b8ca").id,
    );
    expect(flag(harness.command(other).args, "--session-id")).not.toBe(
      harness.session(claimedRun().runId).id,
    );
  });

  test("the session glob names the session file under ~/.claude/projects", () => {
    const session = new ClaudeCodeHarness(credentials).session(
      claimedRun().runId,
    );
    expect(session.id).toMatch(UUID_V4);
    expect(session.glob).toContain(".claude/projects/");
    expect(session.glob.endsWith(`${session.id}.jsonl`)).toBe(true);
  });
});

describe("ClaudeCodeHarness: --settings", () => {
  type Event = "UserPromptSubmit" | "Stop";

  function hookCommands(event: Event): string[] {
    const settings = settingsOf(
      new ClaudeCodeHarness(credentials).command(launch()).args,
    );
    return settings.hooks[event].flatMap((entry) =>
      entry.hooks.map((hook) => hook.command),
    );
  }

  function fire(event: Event, out: string) {
    const input = JSON.stringify({
      session_id: "x",
      hook_event_name: event,
      ...(event === "Stop" ? { stop_hook_active: false } : { prompt: "hi" }),
    });
    for (const command of hookCommands(event)) {
      const result = Bun.spawnSync(["/bin/sh", "-c", command], {
        env: { SPRINT_OUT: out, PATH: "/usr/bin:/bin", HOME: scratch },
        stdin: Buffer.from(input),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(result.exitCode).toBe(0);
    }
  }

  test("has UserPromptSubmit and Stop hooks and a statusLine command", () => {
    const settings = settingsOf(
      new ClaudeCodeHarness(credentials).command(launch()).args,
    );
    for (const event of ["UserPromptSubmit", "Stop"] as const) {
      expect(
        hookCommands(event).some((command) => command.includes(".turns")),
      ).toBe(true);
    }
    expect(settings.statusLine.command.length).toBeGreaterThan(0);
  });

  test("the Stop hook appends stop to $SPRINT_OUT/.turns", async () => {
    const out = join(scratch, "out");
    await mkdir(out, { recursive: true });
    fire("Stop", out);
    expect(await readFile(join(out, ".turns"), "utf8")).toBe("stop\n");
    fire("Stop", out);
    expect(await readTurnLog(join(out, ".turns"))).toEqual({
      stops: 2,
      last: "stop",
    });
  });

  test("the UserPromptSubmit hook appends prompt to $SPRINT_OUT/.turns", async () => {
    const out = join(scratch, "out");
    await mkdir(out, { recursive: true });
    fire("UserPromptSubmit", out);
    expect(await readFile(join(out, ".turns"), "utf8")).toBe("prompt\n");
  });

  test("a turn's hooks leave a log the runner reads in order", async () => {
    const out = join(scratch, "out");
    await mkdir(out, { recursive: true });
    fire("UserPromptSubmit", out);
    fire("Stop", out);
    fire("UserPromptSubmit", out);
    expect(await readFile(join(out, ".turns"), "utf8")).toBe(
      "prompt\nstop\nprompt\n",
    );
    expect(await readTurnLog(join(out, ".turns"))).toEqual({
      stops: 1,
      last: "prompt",
    });
  });
});

describe("ClaudeCodeHarness: CLAUDE_SEED", () => {
  test("is single-line JSON accepting onboarding, bypass mode and the trust dialogs of the worktree and its mirror", () => {
    const { env } = new ClaudeCodeHarness(credentials).command(launch());
    const raw = env.CLAUDE_SEED;
    expect(raw).toBeDefined();
    expect(raw).not.toContain("\n");
    expect(raw).not.toContain("\r");
    const seed = seedSchema.parse(JSON.parse(raw ?? ""));
    expect(seed.projects[WORKTREE]?.hasTrustDialogAccepted).toBe(true);
    expect(seed.projects[MIRROR]?.hasTrustDialogAccepted).toBe(true);
  });

  test("trusts nothing besides the worktree and the mirror", () => {
    const { env } = new ClaudeCodeHarness(credentials).command(launch());
    expect(trustedPaths(env)).toEqual([MIRROR, WORKTREE].sort());
  });

  test("follows the launch's own worktree and mirror", () => {
    const base = launch();
    const worktree = "/mnt/storage/agent-runs/worktrees/other/repo/run2";
    const mirror = "/mnt/build/agent-runs/mirrors/other/repo.git";
    const { env } = new ClaudeCodeHarness(credentials).command({
      ...base,
      paths: { ...base.paths, worktree, mirror },
    });
    expect(trustedPaths(env)).toEqual([mirror, worktree].sort());
  });
});

describe("ClaudeCodeHarness.costFrom", () => {
  const harness = new ClaudeCodeHarness(credentials);

  test("reads cost.total_cost_usd", () => {
    expect(
      harness.costFrom(
        JSON.stringify({
          session_id: "x",
          model: { id: "claude-opus-5-5", display_name: "Opus" },
          cost: { total_cost_usd: 0.4213, total_duration_ms: 1000 },
        }),
      ),
    ).toBeCloseTo(0.4213, 10);
  });

  test("is 0 when the cost is absent", () => {
    expect(harness.costFrom("{}")).toBe(0);
    expect(harness.costFrom(JSON.stringify({ cost: {} }))).toBe(0);
  });

  test("is 0 when the status is not valid JSON", () => {
    expect(harness.costFrom("")).toBe(0);
    expect(harness.costFrom('{"cost":')).toBe(0);
    expect(harness.costFrom("null")).toBe(0);
  });

  test("is 0 when the cost is not a number", () => {
    expect(
      harness.costFrom(JSON.stringify({ cost: { total_cost_usd: "0.5" } })),
    ).toBe(0);
    expect(harness.costFrom(JSON.stringify({ cost: 3 }))).toBe(0);
  });
});

describe("ClaudeCodeHarness.stream", () => {
  test("maps session JSONL, not stream-json results", () => {
    const stream = new ClaudeCodeHarness(credentials).stream();
    stream.push(
      `${JSON.stringify({
        type: "assistant",
        uuid: "00000000-0000-4000-8000-000000000001",
        message: {
          id: "msg_A",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [{ type: "text", text: "Done." }],
          usage: {
            input_tokens: 1,
            output_tokens: 2,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      })}\n`,
    );
    expect(stream.takeDirty().map((message) => message.id)).toEqual(["msg_A"]);
    expect(stream.outcome(0.5)).toMatchObject({
      isError: false,
      text: "Done.",
      totalCostUsd: 0.5,
    });
  });
});

describe("the system prompt and the task prompt", () => {
  test("the system prompt is the kind's preamble plus the run's instructions", () => {
    const base = launch({ slot: { ...claimedRun().slot, kind: "review" } });
    const plain = buildSystemPrompt(base.run);
    expect(plain).toContain('"kind": "review"');
    expect(plain).toContain(
      "Never push, never open or merge pull requests, never tag",
    );
    expect(plain).not.toContain("Instructions for this run");
    const withInstructions = buildSystemPrompt({
      ...base.run,
      config: { ...base.run.config, instructions: "Prefer small diffs." },
    });
    expect(withInstructions.endsWith("Prefer small diffs.")).toBe(true);
  });

  test("every kind's preamble ends on the runner's boundary", () => {
    for (const kind of [
      "implement",
      "review",
      "fix-review",
      "release",
      "custom",
    ] as const) {
      const run = claimedRun({ slot: { ...claimedRun().slot, kind } });
      expect(buildSystemPrompt(run)).toContain(`"kind": "${kind}"`);
      expect(
        buildSystemPrompt(run).trimEnd().endsWith("The runner does that."),
      ).toBe(true);
    }
  });

  test("the prompt names the context, and the findings only for fix-review", () => {
    expect(buildPrompt(launch())).toContain("/out/context/SPRINT.md");
    expect(buildPrompt(launch())).not.toContain("findings.json");
    const fix = launch({
      slot: { ...claimedRun().slot, kind: "fix-review", task: "" },
    });
    expect(buildPrompt(fix)).toContain("/out/context/findings.json");
    expect(buildPrompt(fix)).toContain("Address the latest review's findings.");
  });
});

describe("credential isolation", () => {
  test("a subscription run carries only the OAuth token", () => {
    expect(credentialEnv(claimedRun(), credentials)).toEqual({
      CLAUDE_CODE_OAUTH_TOKEN: credentials.subscriptionToken,
    });
    const env = new ClaudeCodeHarness(credentials).command(launch()).env;
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe(credentials.subscriptionToken);
    expect(Object.keys(env)).not.toContain("ANTHROPIC_AUTH_TOKEN");
    expect(Object.keys(env)).not.toContain("ANTHROPIC_BASE_URL");
    expect(Object.values(env).join("\n")).not.toContain(credentials.gatewayKey);
  });

  test("a gateway run carries only the gateway key", () => {
    const gatewayRun = claimedRun({
      config: { ...claimedRun().config, credential: "gateway" },
    });
    expect(credentialEnv(gatewayRun, credentials)).toEqual({
      ANTHROPIC_BASE_URL: "https://ai-gateway.vercel.sh",
      ANTHROPIC_AUTH_TOKEN: credentials.gatewayKey,
    });
    const env = new ClaudeCodeHarness(credentials).command(
      configured({ credential: "gateway" }),
    ).env;
    expect(env.ANTHROPIC_BASE_URL).toBe("https://ai-gateway.vercel.sh");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(credentials.gatewayKey);
    expect(Object.keys(env)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    expect(Object.values(env).join("\n")).not.toContain(
      credentials.subscriptionToken,
    );
  });

  test("the credential appears only under its own key, never in argv or the seed", () => {
    const command = new ClaudeCodeHarness(credentials).command(launch());
    expect(command.args.join("\n")).not.toContain(
      credentials.subscriptionToken,
    );
    const elsewhere = Object.entries(command.env)
      .filter(([key]) => key !== "CLAUDE_CODE_OAUTH_TOKEN")
      .map(([, value]) => value)
      .join("\n");
    expect(elsewhere).not.toContain(credentials.subscriptionToken);
  });

  test("a missing subscription credential refuses the run", () => {
    expect(() =>
      credentialEnv(claimedRun(), {
        gatewayKey: "x",
        gatewayBaseUrl: credentials.gatewayBaseUrl,
      }),
    ).toThrow(HarnessConfigError);
  });

  test("a missing gateway credential refuses the run", () => {
    const gatewayRun = claimedRun({
      config: { ...claimedRun().config, credential: "gateway" },
    });
    expect(() =>
      credentialEnv(gatewayRun, {
        subscriptionToken: "sk-ant-oat01-x",
        gatewayBaseUrl: credentials.gatewayBaseUrl,
      }),
    ).toThrow(HarnessConfigError);
  });

  test("the command refuses a run whose credential is missing", () => {
    expect(() =>
      new ClaudeCodeHarness({
        gatewayBaseUrl: credentials.gatewayBaseUrl,
      }).command(launch()),
    ).toThrow(HarnessConfigError);
  });
});
