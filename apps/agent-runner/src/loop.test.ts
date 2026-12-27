import { afterEach, describe, expect, test } from "bun:test";
import type {
  ClaimedRun,
  RunnerClaimRequest,
  RunnerMergeCommand,
  RunnerPrWatch,
} from "@repo/schemas";
import type { AdmissionDecision } from "./admission";
import { type Logger, silentLogger } from "./log";
import { RunnerLoop } from "./loop";
import { ServiceTokens } from "./oauth";
import { claimedRun } from "./test-fixtures";
import { WebClient } from "./web-client";

interface FakeWeb {
  url: string;
  claims: RunnerClaimRequest[];
  authorizations: string[];
  tokenRequests: URLSearchParams[];
  queue: Array<{
    runs?: ClaimedRun[];
    commands?: RunnerMergeCommand[];
    prWatches?: RunnerPrWatch[];
  }>;
  stop(): void;
}

let fake: FakeWeb | null = null;

afterEach(() => {
  fake?.stop();
  fake = null;
});

function startFakeWeb(): FakeWeb {
  const state: Omit<FakeWeb, "url" | "stop"> = {
    claims: [],
    authorizations: [],
    tokenRequests: [],
    queue: [],
  };
  let issued = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/api/auth/oauth2/token") {
        state.tokenRequests.push(new URLSearchParams(await request.text()));
        issued += 1;
        return Response.json({
          access_token: `token-${issued}`,
          expires_in: 300,
        });
      }
      if (url.pathname === "/api/admin/sprints/runner/claim") {
        state.authorizations.push(request.headers.get("authorization") ?? "");
        if (issued === 1 && state.claims.length === 0) {
          state.claims.push(await request.json());
          return new Response("expired", { status: 401 });
        }
        state.claims.push(await request.json());
        const next = state.queue.shift() ?? {};
        return Response.json({
          runs: next.runs ?? [],
          commands: next.commands ?? [],
          prWatches: next.prWatches ?? [],
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  return {
    ...state,
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

function loopAgainst(
  web: FakeWeb,
  options: {
    admission?: AdmissionDecision;
    startRun?: (run: ClaimedRun) => Promise<void>;
    merges?: RunnerMergeCommand[];
    watches?: RunnerPrWatch[];
    now?: () => number;
  } = {},
): RunnerLoop {
  const tokens = new ServiceTokens({
    issuer: `${web.url}/api/auth`,
    clientId: "agent-runner",
    clientSecret: "secret",
  });
  const client = new WebClient(
    { url: web.url, resource: "https://denizlg24.com" },
    tokens,
  );
  return new RunnerLoop({
    runnerId: "forge:test",
    web: client,
    admission: async () =>
      options.admission ?? { capacity: 2, admissible: true, reasons: [] },
    startRun: options.startRun ?? (async () => {}),
    merge: async (command) => {
      options.merges?.push(command);
    },
    watchPr: async (watch) => {
      options.watches?.push(watch);
    },
    log: silentLogger,
    now: options.now,
  });
}

describe("RunnerLoop", () => {
  test("claims with a client_credentials token for web, retrying a 401 once", async () => {
    fake = startFakeWeb();
    const loop = loopAgainst(fake);
    await loop.tick();
    expect(fake.tokenRequests).toHaveLength(2);
    expect(fake.tokenRequests[0]?.get("grant_type")).toBe("client_credentials");
    expect(fake.tokenRequests[0]?.get("resource")).toBe(
      "https://denizlg24.com",
    );
    expect(fake.authorizations).toEqual(["Bearer token-1", "Bearer token-2"]);
    expect(fake.claims.at(-1)).toEqual({
      runnerId: "forge:test",
      capacity: 2,
      admissible: true,
    });
  });

  test("sends capacity and admissibility as decided", async () => {
    fake = startFakeWeb();
    const loop = loopAgainst(fake, {
      admission: { capacity: 1, admissible: false, reasons: ["MemAvailable"] },
    });
    await loop.tick();
    expect(fake.claims.at(-1)).toMatchObject({
      capacity: 1,
      admissible: false,
    });
  });

  test("every claim lists the credentials the runner holds", async () => {
    const claims: RunnerClaimRequest[] = [];
    const loop = new RunnerLoop({
      runnerId: "forge:test",
      credentials: ["subscription", "local"],
      web: {
        claim: async (request) => {
          claims.push(request);
          return { runs: [], commands: [], prWatches: [] };
        },
      },
      admission: async () => ({ capacity: 1, admissible: true, reasons: [] }),
      startRun: async () => {},
      merge: async () => {},
      watchPr: async () => {},
      log: silentLogger,
    });
    await loop.tick();
    await loop.tick();
    expect(claims.map((request) => request.credentials)).toEqual([
      ["subscription", "local"],
      ["subscription", "local"],
    ]);
  });

  test("supervises each claimed run once while it is live", async () => {
    fake = startFakeWeb();
    const run = claimedRun();
    fake.queue.push({}, { runs: [run] }, { runs: [run] });
    let release = () => {};
    const started: string[] = [];
    const loop = loopAgainst(fake, {
      startRun: (claimed) => {
        started.push(claimed.runId);
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    await loop.tick();
    await loop.tick();
    expect(loop.liveCount).toBe(1);
    await loop.tick();
    expect(started).toEqual([run.runId]);
    release();
    await loop.idle();
    expect(loop.liveCount).toBe(0);
  });

  test("a failed supervisor frees its slot", async () => {
    fake = startFakeWeb();
    fake.queue.push({}, { runs: [claimedRun()] });
    const loop = loopAgainst(fake, {
      startRun: async () => {
        throw new Error("boom");
      },
    });
    await loop.tick();
    await loop.tick();
    await loop.idle();
    expect(loop.liveCount).toBe(0);
  });

  test("hands merge commands over and throttles PR watches", async () => {
    fake = startFakeWeb();
    const command: RunnerMergeCommand = {
      type: "merge",
      sprintId: "s1",
      repo: "denizlg24/sprint-e2e",
      prNumber: 4,
      sha: "a".repeat(40),
    };
    const watch: RunnerPrWatch = {
      sprintId: "s1",
      repo: "denizlg24/sprint-e2e",
      prNumber: 4,
    };
    fake.queue.push(
      {},
      { commands: [command], prWatches: [watch] },
      { prWatches: [watch] },
      { prWatches: [watch] },
    );
    let clock = 1_000_000;
    const merges: RunnerMergeCommand[] = [];
    const watches: RunnerPrWatch[] = [];
    const loop = loopAgainst(fake, { merges, watches, now: () => clock });
    await loop.tick();
    await loop.tick();
    clock += 15_000;
    await loop.tick();
    clock += 60_000;
    await loop.tick();
    await Bun.sleep(0);
    expect(merges).toEqual([command]);
    expect(watches).toHaveLength(2);
  });

  test("stop ends the ticking without waiting for runs", async () => {
    fake = startFakeWeb();
    fake.queue.push({}, { runs: [claimedRun()] });
    const loop = loopAgainst(fake, {
      startRun: () => new Promise<void>(() => {}),
    });
    await loop.tick();
    await loop.tick();
    loop.start();
    await loop.stop();
    expect(loop.liveCount).toBe(1);
  });
});

interface LogEntry {
  level: keyof Logger;
  message: string;
  reasons?: unknown;
}

const admitted: AdmissionDecision = {
  capacity: 2,
  admissible: true,
  reasons: [],
};
const allBusy: AdmissionDecision = {
  capacity: 0,
  admissible: false,
  reasons: [],
};

function refused(...reasons: string[]): AdmissionDecision {
  return { capacity: 2, admissible: false, reasons };
}

function warned(...reasons: string[]): LogEntry {
  return { level: "warn", message: "not taking new runs", reasons };
}

const resumed: LogEntry = { level: "info", message: "taking new runs again" };

/** Ticks once per decision and returns what each tick logged above debug. */
async function tickThrough(decisions: AdmissionDecision[]): Promise<{
  logged: LogEntry[][];
  claims: RunnerClaimRequest[];
}> {
  let current: LogEntry[] = [];
  const record =
    (level: keyof Logger): Logger["info"] =>
    (message, fields) => {
      current.push(
        fields && "reasons" in fields
          ? { level, message, reasons: fields.reasons }
          : { level, message },
      );
    };
  let decision = admitted;
  const claims: RunnerClaimRequest[] = [];
  const loop = new RunnerLoop({
    runnerId: "forge:test",
    web: {
      claim: async (request) => {
        claims.push(request);
        return { runs: [], commands: [], prWatches: [] };
      },
    },
    admission: async () => decision,
    startRun: async () => {},
    merge: async () => {},
    watchPr: async () => {},
    log: {
      debug: () => {},
      info: record("info"),
      warn: record("warn"),
      error: record("error"),
    },
  });
  const logged: LogEntry[][] = [];
  for (const next of decisions) {
    decision = next;
    current = [];
    await loop.tick();
    logged.push(current);
  }
  return { logged, claims };
}

describe("RunnerLoop admission log", () => {
  test("warns with every reason when a tick is refused", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB", "egress rules not verified"),
    ]);
    expect(logged).toEqual([
      [warned("free disk 43.9 GB", "egress rules not verified")],
    ]);
  });

  test("stays quiet while the same refusal lasts", async () => {
    const reason = "egress rules not verified";
    const { logged } = await tickThrough([
      refused(reason),
      refused(reason),
      refused(reason),
    ]);
    expect(logged).toEqual([[warned(reason)], [], []]);
  });

  test("stays quiet when only the numbers inside a reason change", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB"),
      refused("free disk 44.1 GB"),
      refused("free disk 9 GB"),
      refused("free disk 44 GB"),
    ]);
    expect(logged).toEqual([[warned("free disk 43.9 GB")], [], [], []]);
  });

  test("warns again when the reason is a different one", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB"),
      refused("egress rules not verified"),
    ]);
    expect(logged).toEqual([
      [warned("free disk 43.9 GB")],
      [warned("egress rules not verified")],
    ]);
  });

  test("warns again when a reason is added", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB"),
      refused("free disk 44.1 GB", "egress rules not verified"),
    ]);
    expect(logged).toEqual([
      [warned("free disk 43.9 GB")],
      [warned("free disk 44.1 GB", "egress rules not verified")],
    ]);
  });

  test("says once that a refusal ended", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB"),
      admitted,
      admitted,
    ]);
    expect(logged).toEqual([[warned("free disk 43.9 GB")], [resumed], []]);
  });

  test("warns again when the same refusal returns after it ended", async () => {
    const { logged } = await tickThrough([
      refused("free disk 43.9 GB"),
      admitted,
      refused("free disk 43.9 GB"),
      admitted,
    ]);
    expect(logged).toEqual([
      [warned("free disk 43.9 GB")],
      [resumed],
      [warned("free disk 43.9 GB")],
      [resumed],
    ]);
  });

  test("logs nothing when every tick is admissible", async () => {
    const { logged } = await tickThrough([admitted, admitted]);
    expect(logged).toEqual([[], []]);
  });

  test("logs nothing when only the slots are full", async () => {
    const { logged } = await tickThrough([
      admitted,
      allBusy,
      allBusy,
      admitted,
    ]);
    expect(logged).toEqual([[], [], [], []]);
  });

  test("still claims on every refused tick, as not admissible", async () => {
    const { claims } = await tickThrough([
      refused("free disk 43.9 GB"),
      refused("free disk 44.1 GB"),
      refused("egress rules not verified"),
    ]);
    expect(
      claims.map(({ capacity, admissible }) => ({ capacity, admissible })),
    ).toEqual([
      { capacity: 2, admissible: false },
      { capacity: 2, admissible: false },
      { capacity: 2, admissible: false },
    ]);
  });
});
