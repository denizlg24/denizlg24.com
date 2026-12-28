import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ClaimedRun,
  RunnerCompleteRequestInput,
  RunnerEventsRequest,
  RunnerHeartbeatResponse,
  RunnerTerminalInputResponse,
  RunnerTerminalRequest,
  TerminalInputEvent,
} from "@repo/schemas";
import type { ContainerSpec } from "./docker";
import type { StdinAttach } from "./engine";
import type { StreamingProcess } from "./exec";
import { FINISH_DELAY_MS, IDLE_MS, NUDGE_TEXT, TYPING_HOLD_MS } from "./finish";
import type { Pull } from "./github";
import { ClaudeCodeHarness } from "./harness/claude-code";
import { STATUS_FILE, TURNS_FILE } from "./harness/types";
import { silentLogger } from "./log";
import { recoverRuns } from "./recovery";
import {
  classifyExit,
  decideReattach,
  type GitHubFactory,
  RunSupervisor,
} from "./run";
import { claimedRun } from "./test-fixtures";
import type { RunnerWebApi } from "./web-client";
import {
  type FinalizeOutcome,
  type RunPaths,
  type RunState,
  readRunState,
  runPaths,
  writeRunState,
} from "./workspace";

const HEAD = "e".repeat(40);
const BASE = "f".repeat(40);
const CREDENTIALS = {
  subscriptionToken: "sk-ant-oat01-x",
  gatewayBaseUrl: "https://ai-gateway.vercel.sh",
};

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agent-runner-"));
  await mkdir(join(root, "state"), { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

// ── Session JSONL, as the CLI writes it under ~/.claude/projects ───────────

interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

function assistantLine(
  id: string,
  block: Record<string, unknown>,
  usage: Usage,
  apiError = false,
): string {
  return JSON.stringify({
    type: "assistant",
    uuid: crypto.randomUUID(),
    ...(apiError ? { isApiErrorMessage: true } : {}),
    message: {
      id,
      type: "message",
      role: "assistant",
      model: apiError ? "<synthetic>" : "claude-opus-5-5",
      content: [block],
      usage: {
        input_tokens: usage.input,
        output_tokens: usage.output,
        cache_read_input_tokens: usage.cacheRead,
        cache_creation_input_tokens: usage.cacheWrite,
      },
    },
  });
}

function userLine(content: unknown): string {
  return JSON.stringify({
    type: "user",
    uuid: crypto.randomUUID(),
    message: { role: "user", content },
  });
}

const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

/** A run that creates hello.txt; two API messages, the first on two lines. */
const SESSION_LINES = [
  JSON.stringify({
    type: "file-history-snapshot",
    messageId: "x",
    snapshot: {},
  }),
  userLine("Create hello.txt containing hello."),
  assistantLine(
    "msg_s1",
    { type: "text", text: "Creating the file." },
    { input: 100, output: 10, cacheRead: 1000, cacheWrite: 50 },
  ),
  assistantLine(
    "msg_s1",
    {
      type: "tool_use",
      id: "toolu_s1",
      name: "Bash",
      input: { command: "echo hello > hello.txt" },
    },
    { input: 100, output: 40, cacheRead: 1000, cacheWrite: 50 },
  ),
  userLine([{ type: "tool_result", tool_use_id: "toolu_s1", content: "" }]),
  assistantLine(
    "msg_s2",
    { type: "text", text: "Wrote hello.txt and result.json." },
    { input: 20, output: 5, cacheRead: 2000, cacheWrite: 0 },
  ),
];
const SESSION = SESSION_LINES.map((line) => `${line}\n`).join("");

/** A rejected credential: retries, then the CLI's synthetic error message. */
const AUTH_ERROR_SESSION = [
  userLine("Create hello.txt containing hello."),
  JSON.stringify({
    type: "system",
    subtype: "api_error",
    level: "error",
    uuid: crypto.randomUUID(),
    error: { status: 401 },
    retryAttempt: 1,
    maxRetries: 10,
    retryInMs: 500,
  }),
  assistantLine(
    crypto.randomUUID(),
    {
      type: "text",
      text: "API Error: 401 OAuth token has expired · Please run /login",
    },
    ZERO,
    true,
  ),
]
  .map((line) => `${line}\n`)
  .join("");

const TERMINAL_OUTPUT = [
  "\u001b[?25l\u001b[2J\u001b[H",
  "╭─ Claude Code ─────────────╮\r\n",
  "│ ✻ Welcome — héllo 🙂      │\r\n",
  "╰───────────────────────────╯\r\n",
  "> ",
];

// ── Fakes ──────────────────────────────────────────────────────────────────

class Latch<T> {
  resolve: (value: T) => void = () => {};
  readonly promise: Promise<T>;
  settled = false;
  constructor() {
    this.promise = new Promise<T>((resolve) => {
      this.resolve = (value) => {
        this.settled = true;
        resolve(value);
      };
    });
  }
}

/** A process that prints its chunks, then stays open until `until` or kill. */
function liveProcess(
  chunks: string[],
  until: Promise<unknown>,
  onDrained: () => void,
): StreamingProcess {
  const killed = new Latch<void>();
  const ended = Promise.race([until, killed.promise]);
  return {
    stdout: (async function* () {
      for (const chunk of chunks) yield chunk;
      onDrained();
      await ended;
    })(),
    stderrTail: async () => "",
    exited: ended.then(() => 0),
    kill: () => killed.resolve(),
  };
}

/** A stdin attach whose writes, exclusive or not, never interleave. */
function serialisedAttach(write: (data: string) => Promise<void>): StdinAttach {
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };
  return {
    write: (data) => enqueue(() => write(data)),
    exclusive: (work) => enqueue(() => work(write)),
    close: () => {},
  };
}

function endedProcess(): StreamingProcess {
  return {
    stdout: (async function* () {})(),
    stderrTail: async () => "",
    exited: Promise.resolve(0),
    kill: () => {},
  };
}

interface InputBatch {
  /** Virtual ms after the run starts before web hands this batch out. */
  at?: number;
  events: TerminalInputEvent[];
}

/** Batches handed out in order, or a source asked on every pull. */
type InputSource =
  | InputBatch[]
  | ((elapsed: number) => TerminalInputEvent[] | null);

function fakeWeb(
  heartbeat: RunnerHeartbeatResponse,
  input: InputSource,
  elapsed: () => number,
) {
  const inputAt: number[] = [];
  let lastPulledAt = Number.NEGATIVE_INFINITY;
  const completes: RunnerCompleteRequestInput[] = [];
  const events: RunnerEventsRequest[] = [];
  const terminal: RunnerTerminalRequest[] = [];
  const starts: string[] = [];
  let delivered = 0;
  const web: RunnerWebApi = {
    claim: async () => ({ runs: [], commands: [], prWatches: [] }),
    start: async (runId) => {
      starts.push(runId);
    },
    heartbeat: async () => heartbeat,
    events: async (_runId, request) => {
      events.push(request);
    },
    complete: async (_runId, request) => {
      completes.push(request);
    },
    terminal: async (_runId, request) => {
      terminal.push(request);
    },
    terminalInput: async (
      _runId,
      signal,
    ): Promise<RunnerTerminalInputResponse> => {
      const now = elapsed();
      if (typeof input === "function") {
        // At most one batch per 10 ms of wall clock, so stdin is not flooded.
        const real = performance.now();
        const events = real - lastPulledAt >= 10 ? input(now) : null;
        if (events !== null && events.length > 0) {
          lastPulledAt = real;
          inputAt.push(now);
          return { events, live: true };
        }
      } else {
        const batch = input[delivered];
        if (batch !== undefined && now >= (batch.at ?? 0)) {
          delivered += 1;
          inputAt.push(now);
          return { events: batch.events, live: true };
        }
      }
      // A long-poll with no news, cut short when the runner lets go.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      return { events: [], live: true };
    },
    mergeResult: async () => {},
    prState: async () => {},
  };
  return { web, completes, events, terminal, starts, inputAt };
}

function pull(overrides: Partial<Pull> = {}): Pull {
  return {
    number: 7,
    node_id: "PR_node",
    html_url: "https://github.com/denizlg24/sprint-e2e/pull/7",
    state: "open",
    draft: true,
    body: "",
    head: { sha: HEAD },
    ...overrides,
  };
}

function fakeGitHub() {
  const calls: string[] = [];
  const factory: GitHubFactory = () => ({
    getPull: async () => {
      calls.push("getPull");
      return pull();
    },
    findOpenPull: async () => {
      calls.push("findOpenPull");
      return null;
    },
    createPull: async (_repo, input) => {
      calls.push(`createPull:${input.head}->${input.base}`);
      return pull();
    },
    updatePullBody: async () => {
      calls.push("updatePullBody");
      return pull();
    },
    markReady: async () => {
      calls.push("markReady");
    },
    pullFiles: async () => [],
    createReview: async (_repo, _number, review) => {
      calls.push(`createReview:${review.event}`);
    },
    checkRuns: async () => ({ check_runs: [] }),
    combinedStatus: async () => ({ statuses: [] }),
    requiredChecks: async () => null,
  });
  return { factory, calls };
}

/** One line the agent's hooks append to `.turns`, at a virtual time. */
interface TimedTurn {
  /** Virtual ms after the run starts. */
  at: number;
  line: "stop" | "prompt";
  /** Held back until this many stdin writes arrived. */
  afterWrites?: number;
}

/** When the agent's first turn ends, in virtual ms after the run starts. */
const FIRST_STOP_AT = 5_000;

/**
 * What the agent in the container does once it has written its session.
 * - `turns`: its hooks append these lines; it sits at the prompt in between
 *   and the container ends only when the runner stops it.
 * - `exit`: the CLI exits by itself.
 * - `nudge`: ends a turn without a result; the nudge submits a prompt and
 *   the agent ends another turn, still without a result.
 * - `idle`: never ends a turn.
 */
type Agent =
  | { kind: "turns"; turns: TimedTurn[] }
  | { kind: "exit"; code: number }
  | { kind: "nudge" }
  | { kind: "idle" };

const FINISHES: Agent = {
  kind: "turns",
  turns: [{ at: FIRST_STOP_AT, line: "stop" }],
};

interface Scenario {
  run?: ClaimedRun;
  session?: string;
  terminal?: string[];
  agent?: Agent;
  result?: unknown;
  status?: string;
  finalize?: FinalizeOutcome;
  heartbeat?: RunnerHeartbeatResponse;
  input?: InputSource;
  /** The runner root; the test's own by default. */
  root?: string;
  wait?: (name: string, options?: { timeoutMs?: number }) => Promise<number>;
  now?: () => number;
  containerState?: "exited" | "running";
  /** Virtual ms per wall-clock ms. */
  timeScale?: number;
}

const DEFAULT_TIME_SCALE = 200;

function build(scenario: Scenario) {
  const runRoot = scenario.root ?? root;
  const run = scenario.run ?? claimedRun();
  const paths: RunPaths = runPaths(runRoot, run);
  const agent: Agent = scenario.agent ?? FINISHES;
  // Virtual time runs `timeScale` times faster than the wall clock, and every
  // sleep the runner asks for moves it that far at once.
  const timeScale = scenario.timeScale ?? DEFAULT_TIME_SCALE;
  const realStart = performance.now();
  const start = Date.now();
  let slept = 0;
  const elapsed = () =>
    Math.floor((performance.now() - realStart) * timeScale) + slept;
  const clock = () => start + elapsed();
  const { web, completes, events, terminal, starts, inputAt } = fakeWeb(
    scenario.heartbeat ?? { cancelRequested: false, live: true },
    scenario.input ?? [],
    elapsed,
  );
  const github = fakeGitHub();
  const harness = new ClaudeCodeHarness(CREDENTIALS);
  const session = harness.session(run.runId);

  const specs: ContainerSpec[] = [];
  const envFiles: string[] = [];
  const finalizeCalls: Array<{
    commit: boolean;
    push: boolean;
    salvage?: boolean;
  }> = [];
  const removed: string[] = [];
  const containerCalls: string[] = [];
  const execScripts: Array<{ name: string; script: string }> = [];
  const logsNames: string[] = [];
  const writes: string[] = [];
  const resizes: Array<[string, number, number]> = [];
  const turnsAt: Array<{ line: string; at: number }> = [];
  let stoppedAt: number | null = null;

  const exit = new Latch<number>();
  /** The container is gone, or the daemon is: every stream ends. */
  const streamsEnd = new Latch<void>();
  exit.promise.then(() => streamsEnd.resolve());
  const endContainer = (code: number) => {
    if (!exit.settled) exit.resolve(code);
  };

  let sessionDrained = false;
  let logsDrained = false;
  let nextTurn = 0;
  let nudgeAnswered = false;
  let busy = false;
  const appendTurn = async (line: "stop" | "prompt") => {
    turnsAt.push({ line, at: elapsed() });
    await appendFile(join(paths.out, TURNS_FILE), `${line}\n`);
  };
  const tick = async () => {
    if (busy || !sessionDrained || exit.settled) return;
    busy = true;
    try {
      if (agent.kind === "turns") {
        for (;;) {
          const turn = agent.turns[nextTurn];
          if (turn === undefined) break;
          if (elapsed() < turn.at) break;
          if (writes.length < (turn.afterWrites ?? 0)) break;
          nextTurn += 1;
          await appendTurn(turn.line);
        }
      } else if (agent.kind === "nudge") {
        if (turnsAt.length === 0 && elapsed() >= FIRST_STOP_AT) {
          await appendTurn("stop");
        }
        if (!nudgeAnswered && writes.join("").includes(NUDGE_TEXT)) {
          nudgeAnswered = true;
          await appendTurn("prompt");
          await appendTurn("stop");
        }
      } else if (agent.kind === "exit" && logsDrained) {
        endContainer(agent.code);
      }
    } finally {
      busy = false;
    }
  };

  const agentTimer = setInterval(() => void tick(), 2);
  exit.promise.then(() => clearInterval(agentTimer));

  const supervisor = new RunSupervisor({
    config: {
      root: runRoot,
      image: "img@sha256:x",
      containerRuntime: "runsc",
      network: "agent-runs",
      git: { name: "Sprint Agent", email: "sprint@denizlg24.com" },
    },
    runnerVersion: "test",
    web,
    docker: {
      runDetached: async (spec) => {
        specs.push(spec);
        envFiles.push(await readFile(spec.envFile ?? "", "utf8"));
        return "container-id";
      },
      wait: async (name, options) => {
        try {
          const code = await (scenario.wait ?? (() => exit.promise))(
            name,
            options,
          );
          endContainer(code);
          return code;
        } catch (error) {
          streamsEnd.resolve();
          throw error;
        }
      },
      logs: (name) => {
        logsNames.push(name);
        return liveProcess(
          scenario.terminal ?? TERMINAL_OUTPUT,
          streamsEnd.promise,
          () => {
            logsDrained = true;
            void tick();
          },
        );
      },
      execStream: (name, script) => {
        execScripts.push({ name, script });
        if (!script.includes(session.id)) return endedProcess();
        return liveProcess(
          [scenario.session ?? SESSION],
          streamsEnd.promise,
          () => {
            sessionDrained = true;
            void tick();
          },
        );
      },
      resize: async (name, cols, rows) => {
        resizes.push([name, cols, rows]);
      },
      attachStdin: (name): StdinAttach => {
        containerCalls.push(`attach:${name}`);
        const write = async (data: string) => {
          writes.push(data);
          await tick();
        };
        return serialisedAttach(write);
      },
      stop: async (name) => {
        containerCalls.push(`stop:${name}`);
        stoppedAt ??= elapsed();
        endContainer(143);
      },
      kill: async (name) => {
        containerCalls.push(`kill:${name}`);
        stoppedAt ??= elapsed();
        endContainer(137);
      },
      remove: async (name) => {
        removed.push(name);
      },
      state: async () =>
        scenario.containerState ?? (exit.settled ? "exited" : "running"),
    },
    workspaces: {
      resolvConfMount: {
        source: join(runRoot, "resolv.conf"),
        target: "/etc/resolv.conf",
        readOnly: true,
      },
      createCredsDir: async (runId) => {
        const dir = join(runRoot, "creds", runId);
        await mkdir(dir, { recursive: true });
        return dir;
      },
      prepare: async (claimed, prepared) => {
        await prepareOut(prepared, scenario);
        expect(claimed.runId).toBe(run.runId);
        return { head: BASE, baseTip: BASE, mergeBase: BASE, created: true };
      },
      writeContext: async () => {},
      finalize: async (_run, _paths, _creds, options) => {
        finalizeCalls.push(options);
        return (
          scenario.finalize ?? {
            head: HEAD,
            committed: false,
            ahead: 1,
            push: options.push ? "ok" : "skipped",
          }
        );
      },
    },
    runTokens: {
      mint: async () => ({
        token: "ghs",
        expiresAt: Date.now() + 3_600_000,
        permissions: {},
      }),
    },
    github: github.factory,
    harness,
    log: silentLogger,
    tokenFile: (_run, dir) => ({
      path: join(dir, "github-token"),
      start: async () => {},
      stop: () => {},
      token: () => "ghs",
    }),
    // Virtual time: every wait the runner asks for moves the clock that far.
    sleep: async (ms) => {
      slept += ms;
      await tick();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    now: scenario.now ?? clock,
    heartbeatMs: 10,
    flushMs: 10,
    ci: { graceMs: 0, intervalMs: 0, timeoutMs: 0 },
  });

  const collect = async () => {
    clearInterval(agentTimer);
    return collected();
  };
  const collected = async () => ({
    run,
    paths,
    session,
    completes,
    events,
    terminal,
    starts,
    specs,
    envFiles,
    finalizeCalls,
    removed,
    containerCalls,
    execScripts,
    logsNames,
    writes,
    resizes,
    turnsAt,
    stoppedAt,
    inputAt,
    elapsed: elapsed(),
    github: github.calls,
    state: await readRunState(paths.state),
    exitCode: exit.settled ? await exit.promise : null,
  });
  return { supervisor, run, paths, start, runRoot, collect };
}

async function prepareOut(paths: RunPaths, scenario: Scenario) {
  await mkdir(paths.out, { recursive: true });
  await mkdir(paths.context, { recursive: true });
  if (scenario.result !== undefined) {
    await writeFile(
      paths.result,
      typeof scenario.result === "string"
        ? scenario.result
        : JSON.stringify(scenario.result),
    );
  }
  if (scenario.status !== undefined) {
    await writeFile(join(paths.out, STATUS_FILE), scenario.status);
  }
}

async function execute(scenario: Scenario) {
  const built = build(scenario);
  await built.supervisor.start(built.run);
  return built.collect();
}

/** A runner restart finds the run's container live and its turns logged. */
async function executeReattach(scenario: Scenario, turnLog: string) {
  const built = build(scenario);
  await prepareOut(built.paths, scenario);
  await writeFile(join(built.paths.out, TURNS_FILE), turnLog);
  const credsDir = join(built.runRoot, "creds", built.run.runId);
  await mkdir(credsDir, { recursive: true });
  const state: RunState = {
    run: built.run,
    containerName: `agent-run-${built.run.runId}`,
    credsDir,
    startedAt: built.start - 60_000,
    deadline: built.start + 89 * 60_000,
    milestones: {},
  };
  await writeRunState(built.paths.state, state);
  await built.supervisor.reattach(state);
  return built.collect();
}

const IMPLEMENT_RESULT = {
  kind: "implement",
  summary: "Added hello.txt.",
  changedAreas: ["hello.txt"],
  testsRun: [],
};

function messageIds(events: RunnerEventsRequest[]): string[] {
  return events.flatMap((event) => event.messages.map((message) => message.id));
}

/**
 * The runner reads `.turns` on its own wall-clock timer (every 2 s, not
 * injectable), so every test that waits on a finish costs a few real seconds.
 * The steering tests run virtual time 20x the wall clock: one poll is then
 * 40 virtual seconds, fine enough to tell a 10 s finish from a 60 s hold.
 */
const STEERING_SCALE = 20;
setDefaultTimeout(60_000);

type Outcome = Awaited<ReturnType<typeof execute>>;

describe("RunSupervisor: a clean implement run", () => {
  let cleanRoot = "";
  let clean: Outcome;

  beforeAll(async () => {
    cleanRoot = await mkdtemp(join(tmpdir(), "agent-runner-clean-"));
    await mkdir(join(cleanRoot, "state"), { recursive: true });
    clean = await execute({
      root: cleanRoot,
      result: IMPLEMENT_RESULT,
      status: JSON.stringify({ cost: { total_cost_usd: 0.37 } }),
    });
  });

  afterAll(async () => {
    await rm(cleanRoot, { recursive: true, force: true });
  });

  test("the container gets a TTY and stdin, plus the run's limits and mounts", () => {
    const spec = clean.specs[0];
    expect(clean.specs).toHaveLength(1);
    expect(spec).toMatchObject({
      tty: true,
      interactive: true,
      runtime: "runsc",
      network: "agent-runs",
      user: "1000:1000",
      memory: "12g",
      memorySwap: "12g",
      cpus: 4,
      pidsLimit: 4096,
      readOnly: true,
    });
    expect(spec?.labels).toEqual({ "agent-runner.run": claimedRun().runId });
    expect(
      spec?.mounts?.find((mount) => mount.target === "/run/creds")?.readOnly,
    ).toBe(true);
  });

  test("the container runs the interactive CLI with the run's session id", () => {
    const spec = clean.specs[0];
    const command = spec?.command ?? [];
    expect(spec?.entrypoint).not.toBe("claude");
    expect(command).not.toContain("-p");
    expect(command).not.toContain("--output-format");
    const at = command.indexOf("--session-id");
    expect(at).toBeGreaterThanOrEqual(0);
    expect(command[at + 1]).toBe(clean.session.id);
  });

  test("the env file carries the credential and a one-line CLAUDE_SEED", () => {
    const env = clean.envFiles[0] ?? "";
    expect(env).toContain("CLAUDE_CODE_OAUTH_TOKEN=");
    const seedLine = env
      .split("\n")
      .find((line) => line.startsWith("CLAUDE_SEED="));
    expect(seedLine).toBeDefined();
    const seed: unknown = JSON.parse(
      (seedLine ?? "").slice("CLAUDE_SEED=".length),
    );
    expect(seed).toMatchObject({
      hasCompletedOnboarding: true,
      bypassPermissionsModeAccepted: true,
    });
  });

  test("a valid result and a Stop: the runner ends it, pushes, opens a draft PR and succeeds", () => {
    expect(clean.starts).toHaveLength(1);
    expect(
      clean.containerCalls.some(
        (call) => call.startsWith("stop:") || call.startsWith("kill:"),
      ),
    ).toBe(true);
    expect(clean.finalizeCalls).toEqual([{ commit: true, push: true }]);
    expect(clean.github).toEqual([
      "findOpenPull",
      "createPull:sprint/e2e-ab12->main",
    ]);
    expect(clean.completes).toHaveLength(1);
    expect(clean.completes[0]).toMatchObject({
      status: "succeeded",
      headSha: HEAD,
      pushed: true,
      prNumber: 7,
      prUrl: "https://github.com/denizlg24/sprint-e2e/pull/7",
    });
    expect(clean.events.length).toBeGreaterThan(0);
    expect(clean.removed).toEqual([`agent-run-${claimedRun().runId}`]);
    expect(clean.state?.completedAt).toBeDefined();
  });

  test("the finish waits FINISH_DELAY_MS after the Stop", () => {
    expect(clean.turnsAt[0]?.line).toBe("stop");
    const stopAt = clean.turnsAt[0]?.at ?? Number.POSITIVE_INFINITY;
    expect(clean.stoppedAt ?? 0).toBeGreaterThanOrEqual(
      stopAt + FINISH_DELAY_MS,
    );
  });

  test("a finished run succeeds although the stopped container exits non-zero", () => {
    expect(clean.exitCode).not.toBeNull();
    expect(clean.exitCode).not.toBe(0);
    expect(clean.completes[0]?.status).toBe("succeeded");
  });

  test("usage is the session's, summed per message id, with the status line's cost", () => {
    // msg_s1 once at its last usage (100/40/1000/50) + msg_s2 (20/5/2000/0).
    expect(clean.completes[0]?.usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      cacheReadTokens: 3000,
      cacheWriteTokens: 50,
      costUsd: 0.37,
      notional: true,
    });
  });

  test("the transcript comes from the session file tailed in the container", () => {
    const tail = clean.execScripts.find((exec) =>
      exec.script.includes(clean.session.id),
    );
    expect(tail?.name).toBe(`agent-run-${claimedRun().runId}`);
    const ids = messageIds(clean.events);
    expect(ids).toContain("msg_s1");
    expect(ids).toContain("msg_s2");
    const s2 = clean.events
      .flatMap((event) => event.messages)
      .filter((message) => message.id === "msg_s2")
      .at(-1);
    expect(
      s2?.parts.some(
        (part) =>
          part.type === "text" &&
          part.text === "Wrote hello.txt and result.json.",
      ),
    ).toBe(true);
  });

  test("the terminal output is not parsed as transcript", () => {
    const texts = clean.events
      .flatMap((event) => event.messages)
      .flatMap((message) => message.parts)
      .filter((part) => part.type === "text")
      .map((part) => (part.type === "text" ? part.text : ""));
    expect(texts.some((text) => text.includes("Welcome"))).toBe(false);
  });

  test("the session lines are kept in the run's stream file", async () => {
    const kept = await readFile(clean.paths.stream, "utf8");
    expect(kept).toContain('"msg_s1"');
    expect(kept).toContain('"msg_s2"');
  });

  test("the logs go to web as terminal chunks contiguous from offset 0", () => {
    expect(clean.logsNames).toContain(`agent-run-${claimedRun().runId}`);
    const chunks = clean.terminal.flatMap((request) => request.chunks);
    expect(chunks.length).toBeGreaterThan(0);
    let offset = 0;
    for (const chunk of chunks) {
      expect(chunk.offset).toBe(offset);
      offset += chunk.data.length;
    }
    expect(chunks.map((chunk) => chunk.data).join("")).toBe(
      TERMINAL_OUTPUT.join(""),
    );
  });
});

describe("RunSupervisor: other finished runs", () => {
  test("no status line means a cost of 0", async () => {
    const outcome = await execute({ result: IMPLEMENT_RESULT });
    expect(outcome.completes[0]?.usage?.costUsd).toBe(0);
  });

  test("a review neither commits nor pushes, and posts its findings", async () => {
    const run = claimedRun({
      sprint: { ...claimedRun().sprint, prNumber: 7 },
      slot: { ...claimedRun().slot, kind: "review" },
    });
    const outcome = await execute({
      run,
      result: {
        kind: "review",
        summary: "Looks fine.",
        verdict: "approve",
        findings: [],
      },
      finalize: { head: HEAD, committed: false, ahead: 1, push: "skipped" },
    });
    expect(outcome.finalizeCalls).toEqual([{ commit: false, push: false }]);
    expect(outcome.github).toContain("createReview:COMMENT");
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      pushed: false,
    });
  });

  test("a release marks the PR ready and succeeds without CI when none is required", async () => {
    const run = claimedRun({
      sprint: { ...claimedRun().sprint, prNumber: 7 },
      slot: { ...claimedRun().slot, kind: "release" },
    });
    const outcome = await execute({
      run,
      result: {
        kind: "release",
        summary: "Nothing to bump.",
        steps: [],
        ciRequired: false,
      },
    });
    expect(outcome.github).toContain("markReady");
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      ci: { state: "success" },
    });
  });

  test("a rejected push fails as push-rejected with git's message", async () => {
    const outcome = await execute({
      result: IMPLEMENT_RESULT,
      finalize: {
        head: HEAD,
        committed: true,
        ahead: 2,
        push: "rejected",
        pushError: "! [rejected] HEAD -> sprint/e2e-ab12 (non-fast-forward)",
      },
    });
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "push-rejected" },
      headSha: HEAD,
    });
    expect(outcome.completes[0]?.failure?.message).toContain(
      "non-fast-forward",
    );
    expect(outcome.github).toEqual([]);
  });
});

describe("RunSupervisor: the owner at the terminal", () => {
  test("owner input reaches the container's stdin in order, and resizes resize it", async () => {
    const outcome = await execute({
      result: IMPLEMENT_RESULT,
      agent: {
        kind: "turns",
        turns: [{ at: FIRST_STOP_AT, line: "stop", afterWrites: 2 }],
      },
      input: [
        {
          events: [
            { kind: "input", data: "fix the bug\r" },
            { kind: "resize", cols: 100, rows: 30 },
          ],
        },
        { events: [{ kind: "input", data: "y" }] },
      ],
    });
    expect(outcome.writes).toEqual(["fix the bug\r", "y"]);
    expect(outcome.resizes).toContainEqual([
      `agent-run-${claimedRun().runId}`,
      100,
      30,
    ]);
    expect(outcome.completes[0]?.status).toBe("succeeded");
  });

  test("terminal reports reach stdin but do not hold a pending finish", async () => {
    const reports = [
      "\u001b[I",
      "\u001b[?1;2c",
      "\u001b[12;40R",
      "\u001b]11;rgb:0000/0000/0000\u0007",
    ];
    const reportsUntil = 300_000;
    const outcome = await execute({
      timeScale: STEERING_SCALE,
      result: IMPLEMENT_RESULT,
      input: (elapsed) =>
        elapsed < reportsUntil
          ? reports.map((data) => ({ kind: "input" as const, data }))
          : null,
    });
    expect(outcome.inputAt.length).toBeGreaterThan(0);
    for (const data of outcome.writes) expect(reports).toContain(data);
    expect(outcome.completes[0]?.status).toBe("succeeded");
    // Reports kept arriving while the finish was pending; had they counted
    // as typing, each would have held it 60 s and it could not land before
    // reportsUntil.
    expect(outcome.stoppedAt ?? Number.POSITIVE_INFINITY).toBeLessThan(
      reportsUntil,
    );
  });

  test("typing holds a pending finish TYPING_HOLD_MS past the last keystroke", async () => {
    const typingUntil = 100_000;
    const outcome = await execute({
      timeScale: STEERING_SCALE,
      result: IMPLEMENT_RESULT,
      input: (elapsed) =>
        elapsed < typingUntil ? [{ kind: "input", data: "w" }] : null,
    });
    const lastKeystroke = Math.max(...outcome.inputAt);
    expect(lastKeystroke).toBeGreaterThan(FIRST_STOP_AT + 40_000);
    expect(outcome.stoppedAt ?? 0).toBeGreaterThanOrEqual(
      lastKeystroke + TYPING_HOLD_MS,
    );
    expect(outcome.completes[0]?.status).toBe("succeeded");
  });

  test("a submitted prompt cancels a pending finish until the next Stop", async () => {
    // Typing until 60 s holds the finish to at least 120 s, so it is surely
    // pending when the prompt lands at 70 s.
    const nextStop = 200_000;
    const outcome = await execute({
      timeScale: STEERING_SCALE,
      result: IMPLEMENT_RESULT,
      input: (elapsed) =>
        elapsed < 60_000 ? [{ kind: "input", data: "w" }] : null,
      agent: {
        kind: "turns",
        turns: [
          { at: FIRST_STOP_AT, line: "stop" },
          { at: 70_000, line: "prompt" },
          { at: nextStop, line: "stop" },
        ],
      },
    });
    expect(outcome.turnsAt.map((turn) => turn.line)).toEqual([
      "stop",
      "prompt",
      "stop",
    ]);
    expect(outcome.stoppedAt ?? 0).toBeGreaterThanOrEqual(
      nextStop + FINISH_DELAY_MS,
    );
    expect(outcome.completes[0]?.status).toBe("succeeded");
  });

  test("a Stop and a prompt seen together finish nothing until the next Stop", async () => {
    const nextStop = 150_000;
    const outcome = await execute({
      timeScale: STEERING_SCALE,
      result: IMPLEMENT_RESULT,
      agent: {
        kind: "turns",
        turns: [
          { at: FIRST_STOP_AT, line: "stop" },
          { at: FIRST_STOP_AT, line: "prompt" },
          { at: nextStop, line: "stop" },
        ],
      },
    });
    expect(outcome.stoppedAt ?? 0).toBeGreaterThanOrEqual(
      nextStop + FINISH_DELAY_MS,
    );
    expect(outcome.completes[0]?.status).toBe("succeeded");
  });
});

describe("RunSupervisor: re-attach after a runner restart", () => {
  test("a logged Stop with a valid result finishes the run", async () => {
    const outcome = await executeReattach(
      { result: IMPLEMENT_RESULT, agent: { kind: "idle" } },
      "prompt\nstop\n",
    );
    expect(outcome.stoppedAt).not.toBeNull();
    expect(outcome.specs).toEqual([]);
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      headSha: HEAD,
      pushed: true,
    });
  });

  test("a logged prompt finishes nothing until a new Stop arrives", async () => {
    const newStop = 120_000;
    const outcome = await executeReattach(
      {
        timeScale: STEERING_SCALE,
        result: IMPLEMENT_RESULT,
        agent: { kind: "turns", turns: [{ at: newStop, line: "stop" }] },
      },
      "prompt\nstop\nprompt\n",
    );
    expect(outcome.stoppedAt ?? 0).toBeGreaterThanOrEqual(
      newStop + FINISH_DELAY_MS,
    );
    expect(outcome.completes[0]?.status).toBe("succeeded");
  });
});

describe("RunSupervisor: runs that do not finish cleanly", () => {
  test("no result.json fails as no-result even on exit 0, and nothing is pushed", async () => {
    const outcome = await execute({ agent: { kind: "exit", code: 0 } });
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "no-result" },
    });
    expect(outcome.finalizeCalls).toEqual([]);
  });

  test("an invalid result.json is no-result", async () => {
    const outcome = await execute({
      agent: { kind: "exit", code: 0 },
      result: { kind: "implement", summary: "" },
    });
    expect(outcome.completes[0]?.failure?.code).toBe("no-result");
  });

  test("a result for another kind is no-result", async () => {
    const outcome = await execute({
      agent: { kind: "exit", code: 0 },
      result: { kind: "custom", summary: "Did something else." },
    });
    expect(outcome.completes[0]?.failure?.message).toContain("custom result");
  });

  test("a Stop without a result is nudged once, and a second one is stopped as no-result", async () => {
    // One poll is 600 virtual seconds here, so 15 idle minutes pass in two.
    const outcome = await execute({ agent: { kind: "nudge" }, timeScale: 300 });
    const typed = outcome.writes.join("");
    expect(typed).toContain(NUDGE_TEXT);
    expect(typed.split(NUDGE_TEXT)).toHaveLength(2);
    expect(outcome.turnsAt.map((turn) => turn.line)).toEqual([
      "stop",
      "prompt",
      "stop",
    ]);
    const secondStop = outcome.turnsAt[2]?.at ?? Number.POSITIVE_INFINITY;
    expect(outcome.stoppedAt ?? 0).toBeGreaterThanOrEqual(secondStop + IDLE_MS);
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "no-result" },
    });
  });

  test("a crash without an outcome reports the terminal's recent visible output", async () => {
    const outcome = await execute({
      session: `${userLine("Create hello.txt containing hello.")}\n`,
      terminal: [
        "\u001b[?25l\u001b[2J\u001b[H",
        "╭─ Claude Code ─╮\r\n",
        "\u001b[31mError: ENOSPC: no space left on device\u001b[39m\r\n",
      ],
      agent: { kind: "exit", code: 1 },
      result: IMPLEMENT_RESULT,
    });
    const failure = outcome.completes[0]?.failure;
    expect(failure?.code).toBe("harness-error");
    expect(failure?.message).toContain("ENOSPC: no space left on device");
    expect(failure?.message).not.toContain("\u001b");
  });

  test("an auth failure is harness-error although the CLI exited 0", async () => {
    const outcome = await execute({
      session: AUTH_ERROR_SESSION,
      agent: { kind: "exit", code: 0 },
      result: IMPLEMENT_RESULT,
    });
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "harness-error" },
    });
    expect(outcome.finalizeCalls).toEqual([]);
  });

  test("a lost container fails as runner-lost", async () => {
    const outcome = await execute({
      result: IMPLEMENT_RESULT,
      agent: { kind: "idle" },
      wait: async () => {
        throw new Error("docker wait: Cannot connect to the Docker daemon");
      },
    });
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "runner-lost" },
    });
    expect(outcome.completes[0]?.failure?.message).toContain(
      "Cannot connect to the Docker daemon",
    );
    expect(outcome.finalizeCalls).toEqual([]);
    expect(outcome.github).toEqual([]);
  });

  test("a run stopped at its limit pushes what it left behind", async () => {
    let calls = 0;
    const outcome = await execute({
      agent: { kind: "idle" },
      now: () => (calls++ === 0 ? 0 : 10 ** 12),
      wait: () => new Promise((resolve) => setTimeout(() => resolve(137), 30)),
    });
    expect(outcome.finalizeCalls).toEqual([
      { commit: true, push: true, salvage: true },
    ]);
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "timeout" },
      headSha: HEAD,
      pushed: true,
    });
  });

  test("a container that would not stop is not salvaged", async () => {
    let calls = 0;
    const outcome = await execute({
      agent: { kind: "idle" },
      now: () => (calls++ === 0 ? 0 : 10 ** 12),
      wait: () => new Promise((resolve) => setTimeout(() => resolve(137), 30)),
      containerState: "running",
    });
    expect(outcome.finalizeCalls).toEqual([]);
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "timeout" },
    });
    expect(outcome.completes[0]?.pushed).toBeFalsy();
  });

  test("the wait is bounded by the run's deadline plus a grace", async () => {
    let bound: number | undefined;
    await execute({
      result: IMPLEMENT_RESULT,
      agent: { kind: "idle" },
      wait: async (_name, options) => {
        bound = options?.timeoutMs;
        return 0;
      },
    });
    expect(bound).toBeGreaterThan(5 * 60_000);
  });

  test("a heartbeat that says not live stops the run without completing it", async () => {
    const outcome = await execute({
      result: IMPLEMENT_RESULT,
      agent: { kind: "idle" },
      heartbeat: { cancelRequested: false, live: false },
    });
    expect(outcome.completes).toEqual([]);
  });

  test("a cancel completes as cancelled and marks the workspace for removal", async () => {
    const outcome = await execute({
      result: IMPLEMENT_RESULT,
      agent: { kind: "idle" },
      heartbeat: { cancelRequested: true, live: true },
    });
    expect(outcome.completes[0]?.status).toBe("cancelled");
    expect(outcome.state?.removeNow).toBe(true);
  });
});

describe("classifyExit", () => {
  const base = {
    abandoned: false,
    cancelled: false,
    finished: false,
    timedOut: false,
    exitCode: 0,
    outcome: {
      isError: false,
      subtype: "session",
      text: "done",
      usage: {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      totalCostUsd: 0.01,
    },
    stderrTail: "",
    timeoutMinutes: 90,
    supervisionError: null,
  };

  test("a timeout wins over whatever the stream said", () => {
    expect(classifyExit({ ...base, timedOut: true })).toMatchObject({
      kind: "failed",
      failure: { code: "timeout" },
    });
  });

  test("a crash without an outcome is a harness error with stderr", () => {
    expect(
      classifyExit({
        ...base,
        outcome: null,
        exitCode: 137,
        stderrTail: "Killed",
      }),
    ).toMatchObject({
      kind: "failed",
      failure: {
        code: "harness-error",
        message: "Claude Code exited 137 without a result: Killed",
      },
    });
  });

  test("cancel and abandon come first", () => {
    expect(
      classifyExit({ ...base, cancelled: true, timedOut: true }).kind,
    ).toBe("cancelled");
    expect(
      classifyExit({ ...base, abandoned: true, cancelled: true }).kind,
    ).toBe("abandon");
  });

  test("losing the container fails the run even after a clean result", () => {
    expect(
      classifyExit({ ...base, supervisionError: "docker wait: daemon gone" }),
    ).toMatchObject({
      kind: "failed",
      failure: {
        code: "runner-lost",
        message: "The runner lost the container: docker wait: daemon gone",
      },
    });
    expect(
      classifyExit({
        ...base,
        timedOut: true,
        supervisionError: "docker wait outlived the run's deadline",
      }),
    ).toMatchObject({ kind: "failed", failure: { code: "timeout" } });
  });

  test("a clean result is an exit for the runner to finish", () => {
    expect(classifyExit(base).kind).toBe("exited");
  });

  test("a finished run is a clean exit despite a non-zero code and no outcome", () => {
    expect(
      classifyExit({
        ...base,
        finished: true,
        exitCode: 143,
        outcome: null,
        stderrTail: "Terminated",
      }).kind,
    ).toBe("exited");
    expect(classifyExit({ ...base, finished: true, exitCode: 137 }).kind).toBe(
      "exited",
    );
  });

  test("abandon and cancel still beat finished", () => {
    expect(
      classifyExit({ ...base, finished: true, abandoned: true }).kind,
    ).toBe("abandon");
    expect(
      classifyExit({ ...base, finished: true, cancelled: true }).kind,
    ).toBe("cancelled");
    expect(
      classifyExit({
        ...base,
        finished: true,
        abandoned: true,
        cancelled: true,
      }).kind,
    ).toBe("abandon");
  });

  test("finished beats a timeout", () => {
    expect(
      classifyExit({
        ...base,
        finished: true,
        timedOut: true,
        exitCode: 143,
        outcome: null,
      }).kind,
    ).toBe("exited");
  });

  test("an unfinished non-zero exit without an outcome is still a harness error", () => {
    expect(
      classifyExit({ ...base, outcome: null, exitCode: 143 }),
    ).toMatchObject({ kind: "failed", failure: { code: "harness-error" } });
  });
});

describe("re-attach", () => {
  function state(overrides: Partial<RunState> = {}): RunState {
    return {
      run: claimedRun(),
      containerName: `agent-run-${claimedRun().runId}`,
      credsDir: join(root, "creds", "x"),
      startedAt: 0,
      deadline: Date.now() + 3_600_000,
      milestones: {},
      ...overrides,
    };
  }

  test("decisions", () => {
    const live = { cancelRequested: false, live: true };
    expect(decideReattach(live, state())).toBe("reattach");
    expect(decideReattach(null, state())).toBe("reattach");
    expect(
      decideReattach({ cancelRequested: false, live: false }, state()),
    ).toBe("remove");
    expect(decideReattach(live, null)).toBe("remove");
    expect(decideReattach(live, state({ completedAt: 1 }))).toBe("remove");
  });

  test("boot re-attaches live runs and removes the rest", async () => {
    const kept = claimedRun();
    const dropped = claimedRun({ runId: "6720f0a1b2c3d4e5f6a7b8ca" });
    await writeRunState(runPaths(root, kept).state, state());
    await writeRunState(runPaths(root, dropped).state, state({ run: dropped }));
    const removed: string[] = [];
    const adopted: string[] = [];
    const reattached = await recoverRuns({
      root,
      docker: {
        listRuns: async () => [
          {
            id: "1",
            name: `agent-run-${kept.runId}`,
            runId: kept.runId,
            state: "running",
          },
          {
            id: "2",
            name: `agent-run-${dropped.runId}`,
            runId: dropped.runId,
            state: "exited",
          },
          {
            id: "3",
            name: "agent-run-orphan",
            runId: "orphan",
            state: "running",
          },
        ],
        stop: async () => {},
        remove: async (name) => {
          removed.push(name);
        },
      },
      web: {
        heartbeat: async (runId) => ({
          cancelRequested: false,
          live: runId === kept.runId || runId === "orphan",
        }),
      },
      log: silentLogger,
      reattach: async () => {},
      adopt: (runId) => {
        adopted.push(runId);
      },
    });
    expect(reattached).toEqual([kept.runId]);
    expect(adopted).toEqual([kept.runId]);
    expect(removed).toEqual([`agent-run-${dropped.runId}`, "agent-run-orphan"]);
  });
});
