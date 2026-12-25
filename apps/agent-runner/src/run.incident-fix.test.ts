import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ClaimedRun,
  DEFAULT_RUN_CONFIG,
  type RunnerCompleteRequestInput,
  type RunnerEventsRequest,
  type RunnerTerminalRequest,
  type RunResult,
  type SprintSlotKind,
} from "@repo/schemas";
import type { ContainerSpec } from "./docker";
import type { StreamingProcess } from "./exec";
import type { Pull } from "./github";
import { ClaudeCodeHarness } from "./harness/claude-code";
import { silentLogger } from "./log";
import { type GitHubFactory, RunSupervisor } from "./run";
import { claimedRun } from "./test-fixtures";
import type { RunnerWebApi } from "./web-client";
import { type FinalizeOutcome, runPaths } from "./workspace";

/*
 * An incident fix from claim to completion against fakes of web, docker, git
 * and GitHub, with the real token file. Every step lands in one journal, so a
 * test can say what happened while the container was up.
 */
setDefaultTimeout(30_000);

const HEAD = "e".repeat(40);
const BASE = "f".repeat(40);
const KEY = `llms_${"aB3-_xYz9Q".repeat(4)}k7P`;
const MODEL = "qwen4-35b";
const CREDS_TARGET = "/run/creds";

let root = "";
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agent-runner-incident-"));
  await mkdir(join(root, "state"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function incidentRun(sprint: Partial<ClaimedRun["sprint"]> = {}): ClaimedRun {
  const base = claimedRun();
  return {
    ...base,
    sprint: {
      ...base.sprint,
      branch: "incident-fix/7",
      incident: {
        id: "auto:1",
        issueUrl: "https://github.com/denizlg24/sprint-e2e/issues/7",
        issueNumber: 7,
      },
      ...sprint,
    },
    slot: { ...base.slot, kind: "incident-fix", title: "Fix the incident" },
    config: { ...DEFAULT_RUN_CONFIG, credential: "local", model: MODEL },
  };
}

type IncidentResult = Extract<RunResult, { kind: "incident-fix" }>;
const result = (overrides: Partial<IncidentResult> = {}): IncidentResult => ({
  kind: "incident-fix",
  summary: "Closed the pool on shutdown.",
  outcome: "fixed",
  failingCheck: "uploads answer 500",
  before: [{ command: "bun test uploads", exitCode: 1, output: "1 fail" }],
  after: [{ command: "bun test uploads", exitCode: 0, output: "1 pass" }],
  changedAreas: ["apps/api"],
  ...overrides,
});

const sessionLine = (id: string, text: string) =>
  `${JSON.stringify({
    type: "assistant",
    uuid: crypto.randomUUID(),
    message: {
      id,
      type: "message",
      role: "assistant",
      model: MODEL,
      content: [{ type: "text", text }],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    },
  })}\n`;

function pull(overrides: Partial<Pull> = {}): Pull {
  return {
    number: 31,
    node_id: "PR_node",
    html_url: "https://github.com/denizlg24/sprint-e2e/pull/31",
    state: "open",
    draft: true,
    body: "",
    head: { sha: HEAD, ref: "incident-fix/7" },
    ...overrides,
  };
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

interface Scenario {
  run?: ClaimedRun;
  result?: unknown;
  session?: string[];
  terminal?: string[];
  exitCode?: number;
  finalize?: Partial<FinalizeOutcome>;
  openPull?: Pull;
  /** The run is found past its deadline and the container stopped. */
  timesOut?: boolean;
  /** What the daemon says of the container once the runner is done with it. */
  containerState?: "exited" | "running";
}

async function execute(scenario: Scenario = {}) {
  const run = scenario.run ?? incidentRun();
  const paths = runPaths(root, run);
  const journal: string[] = [];
  const specs: ContainerSpec[] = [];
  const envFiles: { path: string; text: string }[] = [];
  const completes: RunnerCompleteRequestInput[] = [];
  const events: RunnerEventsRequest[] = [];
  const terminal: RunnerTerminalRequest[] = [];
  const pullBodies: string[] = [];
  const githubTokens: string[] = [];
  const credsDirs: string[] = [];
  let tokenSeenInContainer = "";
  const publishes: { dir: string; token: string; exited: boolean }[] = [];
  let exited = false;

  let endContainer: (code: number) => void = () => {};
  const exit = new Promise<number>((resolve) => {
    endContainer = (code) => {
      if (!exited) journal.push("exit");
      exited = true;
      resolve(code);
    };
  });
  let drained = 0;
  const process = (chunks: string[]): StreamingProcess => ({
    stdout: (async function* () {
      for (const chunk of chunks) {
        yield chunk;
        // Long enough for a flush to go out between two halves of a key.
        await Bun.sleep(30);
      }
      drained += 1;
      if (drained === 2 && !scenario.timesOut) {
        endContainer(scenario.exitCode ?? 0);
      }
      await exit;
    })(),
    stderrTail: async () => "",
    exited: exit.then(() => 0),
    kill: () => {},
  });

  const web: RunnerWebApi = {
    claim: async () => ({ runs: [], commands: [], prWatches: [] }),
    start: async () => {},
    heartbeat: async () => ({ cancelRequested: false, live: true }),
    events: async (_id, request) => {
      events.push(structuredClone(request));
    },
    complete: async (_id, request) => {
      journal.push("complete");
      completes.push(request);
    },
    terminal: async (_id, request) => {
      terminal.push(structuredClone(request));
    },
    terminalInput: async () => {
      await Bun.sleep(5);
      return { events: [], live: true };
    },
    mergeResult: async () => {
      journal.push("mergeResult");
    },
    prState: async () => {
      journal.push("prState");
    },
  };

  const github: GitHubFactory = (token) => {
    const called = (name: string) => {
      journal.push(`github:${name}`);
      githubTokens.push(token());
    };
    return {
      getPull: async () => {
        called("getPull");
        return scenario.openPull ?? pull();
      },
      findOpenPull: async () => {
        called("findOpenPull");
        return scenario.openPull ?? null;
      },
      createPull: async (_repo, input) => {
        called("createPull");
        pullBodies.push(input.body);
        return pull({ body: input.body });
      },
      updatePullBody: async (_repo, _number, body) => {
        called("updatePullBody");
        pullBodies.push(body);
        return pull({ body });
      },
      markReady: async () => called("markReady"),
      pullFiles: async () => {
        called("pullFiles");
        return [];
      },
      createReview: async () => called("createReview"),
      checkRuns: async () => {
        called("checkRuns");
        return { check_runs: [] };
      },
      combinedStatus: async () => {
        called("combinedStatus");
        return { statuses: [] };
      },
      requiredChecks: async () => {
        called("requiredChecks");
        return null;
      },
    };
  };

  let clockReads = 0;
  const harness = new ClaudeCodeHarness({
    subscriptionToken: "sk-ant-oat01-x",
    gatewayBaseUrl: "https://ai-gateway.vercel.sh",
    localKey: KEY,
    localBaseUrl: "https://llms.denizlg24.com",
  });
  const sessionId = harness.session(run.runId).id;
  const supervisor = new RunSupervisor({
    config: {
      root,
      image: "img@sha256:x",
      containerRuntime: "runsc",
      network: "agent-runs",
      git: { name: "Sprint Agent", email: "sprint@denizlg24.com" },
    },
    runnerVersion: "test",
    web,
    secrets: [KEY],
    docker: {
      runDetached: async (spec) => {
        journal.push("start");
        specs.push(spec);
        const path = spec.envFile ?? "";
        envFiles.push({ path, text: await readFile(path, "utf8") });
        const creds = spec.mounts?.find(
          (mount) => mount.target === CREDS_TARGET,
        );
        tokenSeenInContainer = await readFile(
          join(creds?.source ?? "", "github-token"),
          "utf8",
        );
        return "container-id";
      },
      wait: () => exit,
      logs: () => process(scenario.terminal ?? ["ready\r\n"]),
      execStream: (_name, script) =>
        process(
          script.includes(sessionId)
            ? (scenario.session ?? [sessionLine("msg_1", "Done.")])
            : [],
        ),
      resize: async () => {},
      attachStdin: () => ({
        write: async () => {},
        exclusive: (work) => work(async () => {}),
        close: () => {},
      }),
      stop: async () => {
        if (scenario.containerState !== "running") endContainer(143);
      },
      kill: async () => {
        if (scenario.containerState !== "running") endContainer(137);
        else setTimeout(() => endContainer(137), 50);
      },
      remove: async () => {
        journal.push("remove");
      },
      state: async () =>
        scenario.containerState ?? (exited ? "exited" : "running"),
    },
    workspaces: {
      resolvConfMount: {
        source: join(root, "resolv.conf"),
        target: "/etc/resolv.conf",
        readOnly: true,
      },
      createCredsDir: async () => {
        const dir = await mkdtemp(join(root, "creds-"));
        credsDirs.push(dir);
        return dir;
      },
      prepare: async (_run, prepared) => {
        await mkdir(prepared.out, { recursive: true });
        await mkdir(prepared.context, { recursive: true });
        if (scenario.result !== undefined) {
          await writeFile(prepared.result, JSON.stringify(scenario.result));
        }
        return { head: BASE, baseTip: BASE, mergeBase: BASE, created: true };
      },
      writeContext: async () => {},
      finalize: async (_run, _paths, _creds, options) => {
        journal.push(options.push ? "push" : "finalize");
        if (options.publishCredsDir) {
          const token = await readFile(
            join(options.publishCredsDir, "github-token"),
            "utf8",
          ).catch(() => "");
          publishes.push({ dir: options.publishCredsDir, token, exited });
        }
        const ahead = scenario.finalize?.ahead ?? 1;
        return {
          head: ahead > 0 ? HEAD : BASE,
          committed: false,
          ahead,
          push: options.push && ahead > 0 ? "ok" : "skipped",
          ...scenario.finalize,
        };
      },
    },
    runTokens: {
      mint: async (_repo, kind) => {
        journal.push(`mint:${kind}`);
        return {
          token: `ghs_${kind}`,
          expiresAt: Date.now() + 3_600_000,
          permissions: {},
        };
      },
    },
    github,
    harness,
    log: silentLogger,
    sleep: () => Bun.sleep(1),
    now: scenario.timesOut
      ? () => (clockReads++ === 0 ? 0 : 10 ** 12)
      : Date.now,
    heartbeatMs: 10,
    flushMs: 10,
    ci: { graceMs: 0, intervalMs: 0, timeoutMs: 0 },
  });
  await supervisor.start(run);

  const mintsOf = (from: number, to?: number) =>
    journal
      .slice(from, to)
      .filter((entry) => entry.startsWith("mint:"))
      .map((entry) => entry.slice("mint:".length));
  const exitAt = journal.indexOf("exit");
  return {
    journal,
    specs,
    envFiles,
    completes,
    events,
    terminal,
    pullBodies,
    githubTokens,
    credsDirs,
    publish: publishes.at(-1),
    tokenSeenInContainer,
    mintedBeforeExit: mintsOf(0, exitAt === -1 ? undefined : exitAt),
    mintedAfterExit: exitAt === -1 ? [] : mintsOf(exitAt),
    github: journal
      .filter((entry) => entry.startsWith("github:"))
      .map((entry) => entry.slice("github:".length)),
    terminalText: terminal
      .flatMap((request) => request.chunks)
      .map((chunk) => chunk.data)
      .join(""),
  };
}

const WRITES: SprintSlotKind[] = [
  "implement",
  "fix-review",
  "release",
  "custom",
];

describe("an incident fix's tokens", () => {
  test("the container only ever holds one minted for incident-fix", async () => {
    const outcome = await execute({ result: result() });
    expect(outcome.completes[0]?.status).toBe("succeeded");
    expect(outcome.tokenSeenInContainer.trim()).toBe("ghs_incident-fix");
    expect(new Set(outcome.mintedBeforeExit)).toEqual(
      new Set(["incident-fix"]),
    );
  });

  test("the write token comes after the exit, in a directory never mounted", async () => {
    const outcome = await execute({ result: result() });
    const written = outcome.mintedAfterExit.filter(
      (kind) => kind !== "incident-fix",
    );
    expect(written.length).toBeGreaterThan(0);
    for (const kind of written) {
      expect(WRITES.map(String)).toContain(kind);
    }
    expect(outcome.publish?.exited).toBe(true);
    expect(outcome.publish?.token.trim()).toBe(`ghs_${written[0]}`);
    const sources = (outcome.specs[0]?.mounts ?? []).map(
      (mount) => mount.source,
    );
    const dir = outcome.publish?.dir ?? "";
    expect(dir).not.toBe("");
    for (const source of sources) {
      expect(dir === source || dir.startsWith(`${source}/`)).toBe(false);
    }
  });

  test("both token directories are gone afterwards", async () => {
    for (const scenario of [
      { result: result() },
      { result: result(), finalize: { push: "rejected", ahead: 1 } as const },
      { exitCode: 1 },
    ]) {
      const outcome = await execute(scenario);
      expect(outcome.credsDirs.length).toBeGreaterThan(0);
      for (const dir of outcome.credsDirs) {
        expect(await exists(dir)).toBe(false);
      }
    }
  });

  test("a container that will not stop gets no write token beside it", async () => {
    const outcome = await execute({
      timesOut: true,
      containerState: "running",
    });
    expect(outcome.completes[0]?.failure?.code).toBe("timeout");
    expect(
      [...outcome.mintedBeforeExit, ...outcome.mintedAfterExit].filter(
        (kind) => kind !== "incident-fix",
      ),
    ).toEqual([]);
    expect(outcome.journal).not.toContain("push");
  });

  test("a timed-out run's salvage is pushed only after the exit", async () => {
    const outcome = await execute({ timesOut: true });
    expect(outcome.completes[0]?.failure?.code).toBe("timeout");
    expect(new Set(outcome.mintedBeforeExit)).toEqual(
      new Set(["incident-fix"]),
    );
    const push = outcome.journal.indexOf("push");
    if (push !== -1) {
      expect(push).toBeGreaterThan(outcome.journal.indexOf("exit"));
      expect(outcome.publish?.exited).toBe(true);
    }
  });
});

describe("an incident fix's pull request", () => {
  const NEVER = [
    "markReady",
    "checkRuns",
    "combinedStatus",
    "requiredChecks",
    "createReview",
  ];

  test("commits open one, never marked ready nor waited on", async () => {
    const outcome = await execute({ result: result() });
    expect(outcome.github.filter((name) => name === "createPull")).toHaveLength(
      1,
    );
    for (const name of NEVER) expect(outcome.github).not.toContain(name);
    expect(outcome.journal).not.toContain("mergeResult");
    expect(outcome.completes).toHaveLength(1);
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      result: result(),
      headSha: HEAD,
      prNumber: 31,
      prUrl: "https://github.com/denizlg24/sprint-e2e/pull/31",
      pushed: true,
    });
    expect(outcome.completes[0]?.ci).toBeUndefined();
    expect(outcome.pullBodies.at(-1)).toContain("#7");
    expect(outcome.pullBodies.at(-1)).toContain("bun test uploads");
  });

  test.each([
    result({ outcome: "could-not-reproduce", before: [], after: [] }),
    result({ outcome: "no-fix", after: [] }),
  ])("no commits opens none and still succeeds: $outcome", async (reported) => {
    const outcome = await execute({
      result: reported,
      finalize: { ahead: 0 },
    });
    expect(outcome.github).not.toContain("createPull");
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      result: reported,
    });
    expect(outcome.completes[0]?.prNumber).toBeUndefined();
    expect(outcome.completes[0]?.prUrl).toBeUndefined();
  });

  test("evidence that does not hold up is no result, and nothing is pushed", async () => {
    const outcome = await execute({
      result: { ...result(), after: [] },
    });
    expect(outcome.completes[0]).toMatchObject({
      status: "failed",
      failure: { code: "no-result" },
    });
    expect(outcome.journal).not.toContain("push");
    expect(outcome.github).not.toContain("createPull");
  });

  test.each([
    ["web knows about", { prNumber: 31 }],
    ["only GitHub knows about", {}],
  ])("a retry replaces the body of one %s", async (_name, sprint) => {
    const outcome = await execute({
      run: incidentRun(sprint),
      result: result({ summary: "NEW-EVIDENCE" }),
      openPull: pull({ body: "Refs #7\n\nOLD-EVIDENCE" }),
    });
    expect(outcome.github).not.toContain("createPull");
    const body = outcome.pullBodies.at(-1) ?? "";
    expect(body).toContain("NEW-EVIDENCE");
    expect(body).toContain("#7");
    expect(body).not.toContain("OLD-EVIDENCE");
    for (const name of NEVER) expect(outcome.github).not.toContain(name);
    expect(outcome.completes[0]).toMatchObject({
      status: "succeeded",
      prNumber: 31,
    });
  });
});

describe("the local key", () => {
  /** Everything the run sent out of the host. */
  const sent = (outcome: Awaited<ReturnType<typeof execute>>) =>
    JSON.stringify([
      outcome.completes,
      outcome.events,
      outcome.terminal,
      outcome.pullBodies,
    ]) + outcome.terminalText;

  test("reaches the container through the env file alone, which is then deleted", async () => {
    const outcome = await execute({ result: result() });
    const [envFile] = outcome.envFiles;
    expect(envFile?.text).toContain(KEY);
    expect(JSON.stringify(outcome.specs)).not.toContain(KEY);
    expect(await exists(envFile?.path ?? "")).toBe(false);
  });

  test("is blanked from the terminal, whole or split, without moving an offset", async () => {
    const chunks = [
      `$ env\r\nKEY=${KEY}\r\n`,
      `again ${KEY.slice(0, 17)}`,
      `${KEY.slice(17)} héllo 🙂\r\n`,
      "> ",
    ];
    const outcome = await execute({ result: result(), terminal: chunks });
    const raw = chunks.join("");
    expect(sent(outcome)).not.toContain(KEY);
    expect(outcome.terminalText).toHaveLength(raw.length);
    const parts = raw.split(KEY);
    let at = 0;
    for (const part of parts) {
      expect(outcome.terminalText.slice(at, at + part.length)).toBe(part);
      at += part.length + KEY.length;
    }
    let offset = 0;
    for (const chunk of outcome.terminal.flatMap((sentIn) => sentIn.chunks)) {
      expect(chunk.offset).toBe(offset);
      offset += chunk.data.length;
    }
  });

  test("terminal output without it arrives whole, even ending like a key", async () => {
    const chunks = ["$ echo\r\n", `llms_nope ${KEY.slice(0, 30)}`];
    const outcome = await execute({ result: result(), terminal: chunks });
    expect(outcome.terminalText).toBe(chunks.join(""));
  });

  test("is blanked from the transcript, whole or split between reads", async () => {
    const line = sessionLine("msg_2", `The key is ${KEY}, noted.`);
    const middle = line.indexOf(KEY) + 9;
    const outcome = await execute({
      result: result(),
      session: [
        sessionLine("msg_1", `First ${KEY}`),
        line.slice(0, middle),
        line.slice(middle),
      ],
    });
    expect(sent(outcome)).not.toContain(KEY);
    const texts = JSON.stringify(outcome.events);
    expect(texts).toContain("The key is ");
    expect(texts).toContain(", noted.");
  });

  test("is blanked from every field of the result and from the pull request", async () => {
    const checks = [
      { command: `curl -H ${KEY}`, exitCode: 1, output: `out ${KEY}` },
    ];
    const outcome = await execute({
      result: result({
        outcome: "no-fix",
        summary: `Used ${KEY} to look.`,
        failingCheck: `check ${KEY}`,
        before: checks,
        after: checks,
        changedAreas: [KEY],
        notes: KEY,
      }),
    });
    expect(outcome.completes[0]?.status).toBe("succeeded");
    expect(outcome.pullBodies.length).toBeGreaterThan(0);
    expect(sent(outcome)).not.toContain(KEY);
    expect(JSON.stringify(outcome.completes)).toContain("to look.");
  });

  test("is blanked from a crash's terminal tail", async () => {
    const outcome = await execute({
      session: [],
      terminal: [`fatal: bad key ${KEY.slice(0, 11)}`, `${KEY.slice(11)}\r\n`],
      exitCode: 1,
    });
    expect(outcome.completes[0]?.failure?.message).toContain("fatal: bad key");
    expect(sent(outcome)).not.toContain(KEY);
  });

  test("is blanked from an API error the session reports", async () => {
    const outcome = await execute({
      session: [
        `${JSON.stringify({
          type: "assistant",
          uuid: crypto.randomUUID(),
          isApiErrorMessage: true,
          message: {
            id: "err",
            type: "message",
            role: "assistant",
            model: "<synthetic>",
            content: [{ type: "text", text: `API Error: 401 ${KEY}` }],
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        })}\n`,
      ],
      result: result(),
    });
    expect(outcome.completes[0]?.status).toBe("failed");
    expect(sent(outcome)).not.toContain(KEY);
  });

  test("is blanked from a refused push", async () => {
    const outcome = await execute({
      result: result(),
      finalize: {
        push: "rejected",
        ahead: 1,
        pushError: `remote: secret ${KEY} found in commit`,
      },
    });
    expect(outcome.completes[0]?.failure?.code).toBe("push-rejected");
    expect(outcome.completes[0]?.failure?.message).toContain("found in commit");
    expect(sent(outcome)).not.toContain(KEY);
    expect(outcome.github).not.toContain("createPull");
  });

  test("an invalid result quoting it does not leak it", async () => {
    const outcome = await execute({
      result: { ...result(), outcome: KEY, [KEY]: KEY },
    });
    expect(outcome.completes[0]?.failure?.code).toBe("no-result");
    expect(sent(outcome)).not.toContain(KEY);
  });
});

describe("an incident fix's workspace", () => {
  const owner = claimedRun({ runId: "6720f0a1b2c3d4e5f6a7b8ca" });
  const fix = runPaths("/srv/runs", incidentRun());
  const own = runPaths("/srv/runs", owner);
  const nested = (a: string, b: string) =>
    a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

  test("shares neither mirror nor package cache with the owner's runs", () => {
    expect(nested(fix.mirror, own.mirror)).toBe(false);
    expect(nested(fix.packageCache, own.packageCache)).toBe(false);
    expect(nested(fix.worktree, own.worktree)).toBe(false);
  });

  test("is separate for every owner kind, which keep sharing theirs", () => {
    for (const kind of [...WRITES, "review"] as const) {
      const paths = runPaths("/srv/runs", {
        ...owner,
        slot: { ...owner.slot, kind },
      });
      expect(paths.mirror).toBe(own.mirror);
      expect(paths.packageCache).toBe(own.packageCache);
    }
  });

  test("mounts nothing of the owner's into the container", async () => {
    const outcome = await execute({ result: result() });
    const ownHere = runPaths(root, owner);
    for (const mount of outcome.specs[0]?.mounts ?? []) {
      expect(nested(mount.source, ownHere.mirror)).toBe(false);
      expect(nested(mount.source, ownHere.packageCache)).toBe(false);
    }
  });
});
