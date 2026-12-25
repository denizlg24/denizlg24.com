import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import {
  type ClaimedRun,
  createSprintSchema,
  createSprintSlotSchema,
  incidentFixResponseSchema,
  type QueueIncidentFix,
  type RunnerClaimRequest,
  type RunnerCompleteRequestInput,
  type RunResult,
  runnerCompleteRequestSchema,
  type SprintReleaseOffer,
} from "@repo/schemas";
import type { MongoMemoryServer } from "mongodb-memory-server";
import { NextRequest } from "next/server";
import type { AdminSession } from "@/lib/require-admin";
import { CodingRunModel } from "@/models/CodingRun";
import { SprintModel } from "@/models/Sprint";
import { SprintSlotModel } from "@/models/SprintSlot";
import {
  clearMongo,
  sprintMongoTestsEnabled,
  startMongo,
  stopMongo,
} from "./mongo.test-util";

/*
 * Incident fixes against a real mongod. Off by default like the other sprint
 * suites; `bun run test:mongo` in apps/web runs it.
 */
mock.module("server-only", () => ({}));
const pushes: string[] = [];
mock.module("./push", () => ({
  pushSprint: (kind: string) => {
    pushes.push(kind);
  },
}));

const RUNNER_CLIENT_ID = "incident-test-runner";
const MODEL = "qwen4-35b";
const ownerSession: AdminSession = {
  user: { email: "owner", role: "admin" },
  via: "session",
};
const runnerSession: AdminSession = {
  user: { email: `client:${RUNNER_CLIENT_ID}`, role: "admin" },
  via: "oauth",
};
let session: AdminSession | null = ownerSession;
class Refused extends Error {}
mock.module("@/lib/require-admin", () => ({
  getAdminSession: mock(async () => session),
  // The real gate refuses by throwing Next's `forbidden()`.
  requireAdmin: mock(async () => {
    if (!session) throw new Refused();
    return null;
  }),
}));

const API = "http://localhost/api/admin/sprints";
const SHA = "b".repeat(40);
const REPO = "denizlg24/denizlg24.com";
const PR_URL = `https://github.com/${REPO}/pull/31`;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const REPORT = "REPORT-MARKER the upload route throws ECONNRESET";
const TITLE = "TITLE-MARKER storage uploads fail";

async function modules() {
  const [incident, service, runner] = await Promise.all([
    import("./incident-fix"),
    import("./service"),
    import("./runner"),
  ]);
  return { ...incident, ...service, ...runner };
}

const input = (
  incidentId = "auto:1",
  overrides: Partial<QueueIncidentFix> = {},
): QueueIncidentFix => ({
  incidentId,
  title: TITLE,
  issueUrl: `https://github.com/${REPO}/issues/7`,
  report: REPORT,
  ...overrides,
});

async function claim(
  overrides: Partial<RunnerClaimRequest> = {},
  now?: Date,
): Promise<ClaimedRun[]> {
  return (await claimResponse(overrides, now)).runs;
}

async function claimResponse(
  overrides: Partial<RunnerClaimRequest> = {},
  now?: Date,
) {
  const { claimRuns } = await modules();
  return claimRuns(
    {
      runnerId: "r",
      capacity: 2,
      admissible: true,
      credentials: ["subscription", "local"],
      ...overrides,
    },
    now,
  );
}

const kinds = (runs: ClaimedRun[]) => runs.map((run) => run.slot.kind);

async function claimedFix(incidentId = "auto:1") {
  const { queueIncidentFix } = await modules();
  const fix = await queueIncidentFix(input(incidentId));
  const [run] = await claim();
  if (run?.sprint.id !== fix.sprintId)
    throw new Error("the fix was not claimed");
  return { sprintId: fix.sprintId, run };
}

async function ownerSlot(at: Date, title = "Owner work") {
  const { createSprint, activateSprint, createSlot } = await modules();
  const sprint = await createSprint(
    createSprintSchema.parse({ title, repo: "denizlg24/sprint-e2e" }),
  );
  await activateSprint(sprint.id);
  const slot = await createSlot(
    sprint.id,
    createSprintSlotSchema.parse({
      at: at.toISOString(),
      kind: "implement",
      title,
      task: "Do the thing",
    }),
  );
  return { sprintId: sprint.id, slotId: slot.id };
}

const FIXED: Extract<RunResult, { kind: "incident-fix" }> = {
  kind: "incident-fix",
  summary: "Closed the pool on shutdown.",
  outcome: "fixed",
  failingCheck: "bun test uploads",
  before: [{ command: "bun test uploads", exitCode: 1, output: "1 fail" }],
  after: [{ command: "bun test uploads", exitCode: 0, output: "1 pass" }],
  changedAreas: ["apps/api"],
};

async function complete(
  runId: string,
  overrides: Partial<RunnerCompleteRequestInput> = {},
) {
  const { completeRun } = await modules();
  return completeRun(
    runId,
    runnerCompleteRequestSchema.parse({
      status: "succeeded",
      result: FIXED,
      headSha: SHA,
      prNumber: 31,
      prUrl: PR_URL,
      pushed: true,
      ...overrides,
    }),
  );
}

const failed: Partial<RunnerCompleteRequestInput> = {
  status: "failed",
  result: undefined,
  failure: { code: "no-result", message: "wrote no result" },
};

const GREEN = {
  state: "success",
  checkedAt: "2026-12-25T09:00:00.000Z",
} as const;

const refusal = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => "accepted",
    (error: unknown) => error,
  );

async function withRelease(
  sprintId: string,
  state: SprintReleaseOffer["state"],
) {
  const release = { runId: "r", sha: SHA, readyAt: new Date(0), state };
  await SprintModel.updateOne(
    { _id: sprintId },
    {
      prNumber: 31,
      prUrl: PR_URL,
      prState: "open",
      branchLocked: true,
      release,
    },
  );
}

async function stored(sprintId: string) {
  const sprint = await SprintModel.findById(sprintId).lean();
  if (!sprint) throw new Error("the sprint is gone");
  return sprint;
}

const savedEnv = {
  INCIDENT_FIX_MODEL: process.env.INCIDENT_FIX_MODEL,
  AGENT_RUNNER_CLIENT_ID: process.env.AGENT_RUNNER_CLIENT_ID,
};

function restoreEnv() {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

describe.skipIf(!sprintMongoTestsEnabled)("incident fixes", () => {
  let server: MongoMemoryServer;

  beforeAll(async () => {
    server = await startMongo("sprints-incident-fix-test");
    await Promise.all([
      SprintModel.init(),
      SprintSlotModel.init(),
      CodingRunModel.init(),
    ]);
  }, 600_000);

  afterAll(async () => {
    restoreEnv();
    await stopMongo(server);
  });

  beforeEach(async () => {
    await clearMongo();
    pushes.length = 0;
    session = ownerSession;
    process.env.INCIDENT_FIX_MODEL = MODEL;
    process.env.AGENT_RUNNER_CLIENT_ID = RUNNER_CLIENT_ID;
  });

  describe("nothing merges one", () => {
    test("the owner's merge is refused with a ready release, which stays as it was", async () => {
      const { requestMerge } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      await withRelease(sprintId, "ready");
      const before = await stored(sprintId);

      expect(await refusal(requestMerge(sprintId))).toMatchObject({
        status: 409,
      });
      const after = await stored(sprintId);
      expect(after.release).toEqual(before.release);
      expect(after.release?.state).toBe("ready");
      expect(after.prState).toBe("open");
    });

    test("the merge is refused at every stage of the fix", async () => {
      const { queueIncidentFix, requestMerge, cancelSprint } = await modules();
      const { sprintId } = await queueIncidentFix(input());
      await withRelease(sprintId, "ready");
      const refused = { status: 409 };
      expect(await refusal(requestMerge(sprintId))).toMatchObject(refused);
      await claim();
      expect(await refusal(requestMerge(sprintId))).toMatchObject(refused);
      await cancelSprint(sprintId);
      expect(await refusal(requestMerge(sprintId))).toMatchObject(refused);
      await SprintModel.updateOne({ _id: sprintId }, { status: "active" });
      await withRelease(sprintId, "failed");
      expect(await refusal(requestMerge(sprintId))).toMatchObject(refused);
      expect((await stored(sprintId)).release?.state).toBe("failed");
    });

    test("a claim carries no merge command even when the stored release says merging", async () => {
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      await withRelease(sprintId, "merging");
      for (const status of ["active", "completed"] as const) {
        await SprintModel.updateOne({ _id: sprintId }, { status });
        for (const request of [
          {},
          { capacity: 0 },
          { admissible: false },
          { credentials: undefined },
        ]) {
          expect((await claimResponse(request)).commands).toEqual([]);
        }
      }
    });

    test("an owner sprint merging beside it still gets its command, alone", async () => {
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      await withRelease(sprintId, "merging");
      const owner = await ownerSlot(new Date(Date.now() + HOUR));
      await SprintModel.updateOne(
        { _id: owner.sprintId },
        {
          prNumber: 9,
          release: {
            runId: "r",
            sha: SHA,
            readyAt: new Date(),
            state: "merging",
          },
        },
      );
      const { commands } = await claimResponse();
      expect(commands.map((command) => command.sprintId)).toEqual([
        owner.sprintId,
      ]);
    });

    test("completing with green CI and a head sha offers no release", async () => {
      const { requestMerge } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId, { ci: GREEN });
      expect((await stored(sprintId)).release).toBeUndefined();
      expect(pushes).not.toContain("sprint_release_ready");
      expect(await refusal(requestMerge(sprintId))).toMatchObject({
        status: 409,
      });
    });

    test("a release result reported for it offers no release either", async () => {
      const { sprintId, run } = await claimedFix();
      await refusal(
        complete(run.runId, {
          result: {
            kind: "release",
            summary: "bumped",
            steps: [],
            ciRequired: false,
          },
          ci: GREEN,
        }),
      );
      expect((await stored(sprintId)).release).toBeUndefined();
      expect(pushes).not.toContain("sprint_release_ready");
    });

    test("a merge result reported for it is refused and changes nothing", async () => {
      const { recordMergeResult } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      await withRelease(sprintId, "merging");
      const before = await stored(sprintId);
      for (const result of [
        { ok: true, mergeSha: "c".repeat(40) },
        { ok: false, error: "conflict" },
      ]) {
        expect(
          await refusal(recordMergeResult(sprintId, result)),
        ).toMatchObject({ status: 409 });
      }
      const after = await stored(sprintId);
      expect(after.release).toEqual(before.release);
      expect(after.prState).toBe(before.prState);
    });

    test("the merge and merge-result routes answer 409", async () => {
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      await withRelease(sprintId, "ready");
      const context = { params: Promise.resolve({ id: sprintId }) };
      const merge = await import("@/app/api/admin/sprints/[id]/merge/route");
      const merged = await merge.POST(
        new NextRequest(`${API}/${sprintId}/merge`, { method: "POST" }),
        context,
      );
      expect(merged.status).toBe(409);

      session = runnerSession;
      const report = await import(
        "@/app/api/admin/sprints/runner/sprints/[id]/merge-result/route"
      );
      const reported = await report.POST(
        new NextRequest(`${API}/runner/sprints/${sprintId}/merge-result`, {
          method: "POST",
          body: JSON.stringify({ ok: true, mergeSha: "c".repeat(40) }),
        }),
        context,
      );
      expect(reported.status).toBe(409);
      expect((await stored(sprintId)).release?.state).toBe("ready");
    });
  });

  describe("queueing", () => {
    test.each(["INCIDENT_FIX_MODEL", "AGENT_RUNNER_CLIENT_ID"] as const)(
      "is refused and stores nothing without %s",
      async (name) => {
        const { queueIncidentFix } = await modules();
        for (const value of [undefined, ""]) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
          expect(await refusal(queueIncidentFix(input()))).toMatchObject({
            status: 503,
            code: "NOT_CONFIGURED",
          });
        }
        expect(await SprintModel.countDocuments()).toBe(0);
        expect(await SprintSlotModel.countDocuments()).toBe(0);
        expect(await CodingRunModel.countDocuments()).toBe(0);
      },
    );

    test("creates one active sprint with one incident-fix slot", async () => {
      const { queueIncidentFix, getSprintDetail } = await modules();
      const fix = await queueIncidentFix(input("auto:1"));
      expect(fix.state).toBe("queued");
      const { sprint, slots, runs } = await getSprintDetail(fix.sprintId);
      expect(sprint).toMatchObject({
        status: "active",
        repo: REPO,
        baseBranch: "main",
        incident: {
          id: "auto:1",
          issueUrl: `https://github.com/${REPO}/issues/7`,
          issueNumber: 7,
        },
      });
      expect(sprint.branch).toMatch(/^incident-fix\/.+/);
      expect(slots.map((slot) => slot.kind)).toEqual(["incident-fix"]);
      expect(runs).toEqual([]);
      expect(await SprintModel.countDocuments()).toBe(1);
    });

    test("runs on the issue's own repository", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(
        input("auto:1", { issueUrl: "https://github.com/acme/api/issues/12" }),
      );
      const [run] = await claim();
      expect(run?.sprint.repo).toBe("acme/api");
      expect(run?.sprint.incident?.issueNumber).toBe(12);
    });

    test("runs on the local credential, the configured model and 180 minutes", async () => {
      const { run } = await claimedFix();
      expect(run.config).toMatchObject({
        credential: "local",
        model: MODEL,
        timeoutMinutes: 180,
      });
    });

    test("the same incident again is the same sprint and slot, whatever its state", async () => {
      const { queueIncidentFix } = await modules();
      const first = await queueIncidentFix(input());
      const again = await queueIncidentFix(
        input("auto:1", { title: "Reworded", report: "Other words" }),
      );
      expect(again.sprintId).toBe(first.sprintId);
      const [run] = await claim();
      expect((await queueIncidentFix(input())).sprintId).toBe(first.sprintId);
      await complete(run?.runId ?? "", failed);
      expect((await queueIncidentFix(input())).sprintId).toBe(first.sprintId);
      expect(await SprintModel.countDocuments()).toBe(1);
      expect(await SprintSlotModel.countDocuments()).toBe(1);
      expect(await claim()).toEqual([]);
    });

    test("the same incident queued concurrently is one sprint and one slot", async () => {
      const { queueIncidentFix } = await modules();
      const fixes = await Promise.all(
        Array.from({ length: 12 }, () => queueIncidentFix(input())),
      );
      expect(new Set(fixes.map((fix) => fix.sprintId)).size).toBe(1);
      expect(await SprintModel.countDocuments()).toBe(1);
      expect(await SprintSlotModel.countDocuments()).toBe(1);
    });

    test("different incidents get different sprints, slots and branches", async () => {
      const { queueIncidentFix } = await modules();
      const ids = ["auto:1", "auto:2", "manual:1", "AUTO:1", "auto:1 "];
      const fixes = await Promise.all(
        ids.map((id, index) =>
          queueIncidentFix(
            input(id, {
              issueUrl: `https://github.com/${REPO}/issues/${index + 1}`,
            }),
          ),
        ),
      );
      expect(new Set(fixes.map((fix) => fix.sprintId)).size).toBe(ids.length);
      const sprints = await SprintModel.find().lean();
      expect(new Set(sprints.map((sprint) => sprint.branch)).size).toBe(
        ids.length,
      );
      expect(await SprintSlotModel.countDocuments()).toBe(ids.length);
    });
  });

  describe("scheduling", () => {
    test.each([
      ["none", undefined],
      ["an empty list", []],
      ["only the owner's", ["subscription", "gateway"] as const],
    ])(
      "a runner whose claim lists %s gets none",
      async (_name, credentials) => {
        const { queueIncidentFix } = await modules();
        await queueIncidentFix(input());
        expect(
          await claim({
            credentials: credentials ? [...credentials] : undefined,
          }),
        ).toEqual([]);
        expect(kinds(await claim())).toEqual(["incident-fix"]);
      },
    );

    test("a runner without local still gets the owner's work", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(input());
      await ownerSlot(new Date(Date.now() - MINUTE));
      expect(kinds(await claim({ credentials: undefined }))).toEqual([
        "implement",
      ]);
    });

    test("no capacity or an inadmissible host gets none", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(input());
      expect(await claim({ capacity: 0 })).toEqual([]);
      expect(await claim({ admissible: false })).toEqual([]);
    });

    test("an owner slot due at the same time goes first, although newer and with room for both", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(input(), new Date(Date.now() - HOUR));
      await ownerSlot(new Date(Date.now() - MINUTE));
      const first = await claim({ capacity: 8 });
      expect(kinds(first)).toEqual(["implement"]);
      expect(await claim({ capacity: 8 })).toEqual([]);
      await complete(first[0]?.runId ?? "", failed);
      expect(kinds(await claim({ capacity: 8 }))).toEqual(["incident-fix"]);
    });

    test("an owner slot due later does not hold it back", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(input());
      await ownerSlot(new Date(Date.now() + HOUR));
      expect(kinds(await claim())).toEqual(["incident-fix"]);
    });

    test("waits while an owner run is live, queued or running", async () => {
      const { queueIncidentFix, startRun } = await modules();
      await ownerSlot(new Date(Date.now() - MINUTE));
      const [owner] = await claim();
      const runId = owner?.runId ?? "";
      await queueIncidentFix(input());
      expect(await claim()).toEqual([]);
      await startRun(runId, {
        baseSha: SHA,
        workspacePath: "/runs/x",
        runnerVersion: "1",
      });
      expect(await claim()).toEqual([]);
      await complete(runId, failed);
      expect(kinds(await claim())).toEqual(["incident-fix"]);
    });

    test("a running fix does not hold back owner work", async () => {
      await claimedFix();
      await ownerSlot(new Date(Date.now() - MINUTE));
      expect(kinds(await claim({ capacity: 1 }))).toEqual(["implement"]);
    });

    test("one is live at a time whatever the capacity; the next follows it", async () => {
      const { queueIncidentFix } = await modules();
      for (const id of ["auto:1", "auto:2", "auto:3"]) {
        await queueIncidentFix(input(id));
      }
      const seen = new Set<string>();
      for (let round = 0; round < 3; round += 1) {
        const runs = await claim({ capacity: 8 });
        expect(kinds(runs)).toEqual(["incident-fix"]);
        expect(await claim({ capacity: 8 })).toEqual([]);
        seen.add(runs[0]?.sprint.incident?.id ?? "");
        await complete(runs[0]?.runId ?? "", round === 1 ? failed : {});
      }
      expect([...seen].sort()).toEqual(["auto:1", "auto:2", "auto:3"]);
      expect(await claim({ capacity: 8 })).toEqual([]);
    });

    test("concurrent claims start one between them and lose none", async () => {
      const { queueIncidentFix } = await modules();
      for (const id of ["auto:1", "auto:2", "auto:3"]) {
        await queueIncidentFix(input(id));
      }
      const claims = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          claim({ runnerId: `r${index}`, capacity: 8 }),
        ),
      );
      const runs = claims.flat();
      expect(kinds(runs)).toEqual(["incident-fix"]);
      expect(
        await CodingRunModel.countDocuments({
          kind: "incident-fix",
          status: { $in: ["queued", "running"] },
        }),
      ).toBe(1);
      await complete(runs[0]?.runId ?? "");
      const second = await claim();
      expect(kinds(second)).toEqual(["incident-fix"]);
      await complete(second[0]?.runId ?? "");
      expect(kinds(await claim())).toEqual(["incident-fix"]);
    });

    test("a fix whose runner was lost makes way for the next", async () => {
      const { queueIncidentFix, getIncidentFix } = await modules();
      await queueIncidentFix(input("auto:1"));
      await queueIncidentFix(input("auto:2"));
      const [first] = await claim();
      const next = await claim({}, new Date(Date.now() + 10 * MINUTE));
      expect(kinds(next)).toEqual(["incident-fix"]);
      expect(next[0]?.sprint.id).not.toBe(first?.sprint.id);
      expect(
        await getIncidentFix(first?.sprint.incident?.id ?? ""),
      ).toMatchObject({ state: "failed", failure: { code: "runner-lost" } });
    });
  });

  describe("a fix that never starts", () => {
    const DUE = new Date("2026-12-20T09:00:00.000Z");
    const after = (ms: number) => new Date(DUE.getTime() + ms);

    test("outlives the owner's two-hour limit and can still be claimed", async () => {
      const { queueIncidentFix, getIncidentFix } = await modules();
      await queueIncidentFix(input(), DUE);
      for (const at of [2 * HOUR + MINUTE, 12 * HOUR, 24 * HOUR - MINUTE]) {
        expect(await claim({ admissible: false }, after(at))).toEqual([]);
        expect((await getIncidentFix("auto:1")).state).toBe("queued");
      }
      expect(kinds(await claim({}, after(24 * HOUR - MINUTE)))).toEqual([
        "incident-fix",
      ]);
    });

    test.each<[string, Partial<RunnerClaimRequest>]>([
      ["an inadmissible host", { admissible: false }],
      ["a runner without the local credential", { credentials: undefined }],
      ["a runner with no room", { capacity: 0 }],
    ])("fails after 24 hours with %s", async (_name, request) => {
      const { queueIncidentFix, getIncidentFix } = await modules();
      await queueIncidentFix(input(), DUE);
      expect(await claim(request, after(24 * HOUR + MINUTE))).toEqual([]);
      const fix = await getIncidentFix("auto:1");
      expect(fix.state).toBe("failed");
      expect(fix.failure?.code).toBe("admission-timeout");
    });

    test("an owner slot still fails after two hours", async () => {
      const { slotId } = await ownerSlot(DUE);
      await claim({ admissible: false }, after(2 * HOUR - MINUTE));
      expect((await SprintSlotModel.findById(slotId))?.status).not.toBe(
        "failed",
      );
      await claim({ admissible: false }, after(2 * HOUR + MINUTE));
      expect((await SprintSlotModel.findById(slotId))?.status).toBe("failed");
    });
  });

  describe("what the runner is handed", () => {
    test("names the incident and its issue", async () => {
      const { run } = await claimedFix("auto:42");
      expect(run.sprint.incident).toEqual({
        id: "auto:42",
        issueUrl: `https://github.com/${REPO}/issues/7`,
        issueNumber: 7,
      });
    });

    test("keeps the report and title out of SPRINT.md", async () => {
      const { run } = await claimedFix();
      expect(run.context.length).toBeGreaterThan(0);
      expect(run.context).not.toContain("REPORT-MARKER");
      expect(run.context).not.toContain("TITLE-MARKER");
    });

    test("carries the report in the task and nowhere else", async () => {
      const { run } = await claimedFix();
      expect(run.slot.task).toContain(REPORT);
      expect(
        JSON.stringify({ ...run, slot: { ...run.slot, task: "" } }),
      ).not.toContain("REPORT-MARKER");
    });

    test("marks each incident's report block with its own nonce", async () => {
      const { queueIncidentFix } = await modules();
      const ids = ["auto:1", "auto:2"];
      for (const id of ids) await queueIncidentFix(input(id));
      const slots = await SprintSlotModel.find().lean();
      const [first, second] = slots.map((slot) =>
        ids.reduce((task, id) => task.replaceAll(id, "ID"), slot.task),
      );
      expect(first).toContain(REPORT);
      expect(second).toContain(REPORT);
      expect(first).not.toBe(second);
    });

    test("accepts the longest report the contract allows", async () => {
      const { queueIncidentFix } = await modules();
      await queueIncidentFix(
        input("auto:1", {
          title: "t".repeat(200),
          report: "x".repeat(100_000),
        }),
      );
      const [run] = await claim();
      expect(run?.slot.task.length).toBeLessThanOrEqual(40_000);
      expect(run?.slot.task).toContain("xxxxxxxxxx");
    });
  });

  describe("the owner's hands on it", () => {
    const slotOf = async (sprintId: string) => {
      const slot = await SprintSlotModel.findOne({ sprintId }).lean();
      if (!slot) throw new Error("no slot");
      return slot;
    };

    test.each(["before it runs", "after it ended"])(
      "slots and sprint cannot be edited %s",
      async (when) => {
        const {
          queueIncidentFix,
          createSlot,
          updateSlot,
          deleteSlot,
          updateSprint,
        } = await modules();
        const { sprintId } = await queueIncidentFix(input());
        if (when === "after it ended") {
          const [run] = await claim();
          await complete(run?.runId ?? "", failed);
        }
        const slot = await slotOf(sprintId);
        const sprint = await stored(sprintId);
        const slotId = slot._id.toString();
        const edits = [
          () =>
            createSlot(
              sprintId,
              createSprintSlotSchema.parse({
                at: new Date().toISOString(),
                kind: "release",
                title: "Ship it",
              }),
            ),
          () => updateSlot(sprintId, slotId, { kind: "release" }),
          () => updateSlot(sprintId, slotId, { title: "Renamed" }),
          () =>
            updateSlot(sprintId, slotId, {
              config: { credential: "subscription" },
            }),
          () => deleteSlot(sprintId, slotId),
          () => updateSprint(sprintId, { branch: "sprint/plain" }),
          () => updateSprint(sprintId, { title: "Renamed" }),
          () =>
            updateSprint(sprintId, {
              defaults: { credential: "subscription" },
            }),
        ];
        for (const edit of edits) {
          expect(await refusal(edit())).toMatchObject({ status: 409 });
        }
        expect(await slotOf(sprintId)).toEqual(slot);
        expect(await stored(sprintId)).toEqual(sprint);
        expect(await SprintSlotModel.countDocuments()).toBe(1);
      },
    );

    test("a failed fix can be retried and stays an unmergeable local run", async () => {
      const { retrySlot, getIncidentFix, requestMerge } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId, failed);
      const slot = await slotOf(sprintId);
      await retrySlot(sprintId, slot._id.toString());
      expect((await getIncidentFix("auto:1")).state).toBe("queued");

      const [again] = await claim();
      expect(again?.sprint.id).toBe(sprintId);
      expect(again?.runId).not.toBe(run.runId);
      expect(again?.slot.kind).toBe("incident-fix");
      expect(again?.config).toMatchObject({
        credential: "local",
        model: MODEL,
      });
      expect((await getIncidentFix("auto:1")).state).toBe("running");
      await complete(again?.runId ?? "", { ci: GREEN });
      expect((await getIncidentFix("auto:1")).state).toBe("succeeded");
      expect((await stored(sprintId)).release).toBeUndefined();
      expect(await refusal(requestMerge(sprintId))).toMatchObject({
        status: 409,
      });
    });

    test("a retry a day later is due from the retry, not from the first attempt", async () => {
      const { queueIncidentFix, retrySlot, getIncidentFix } = await modules();
      const { sprintId } = await queueIncidentFix(
        input(),
        new Date(Date.now() - 25 * HOUR),
      );
      await claim({ admissible: false });
      expect((await getIncidentFix("auto:1")).state).toBe("failed");
      const slot = await slotOf(sprintId);
      await retrySlot(sprintId, slot._id.toString());
      expect(kinds(await claim())).toEqual(["incident-fix"]);
    });

    test("it can be cancelled before it starts, and is then not handed out", async () => {
      const { queueIncidentFix, cancelSprint, getIncidentFix } =
        await modules();
      const { sprintId } = await queueIncidentFix(input());
      expect((await cancelSprint(sprintId)).status).toBe("cancelled");
      expect((await getIncidentFix("auto:1")).state).toBe("cancelled");
      expect(await claim()).toEqual([]);
    });

    test("it can be cancelled while it runs", async () => {
      const { cancelSprint, heartbeatRun, getIncidentFix } = await modules();
      const { sprintId, run } = await claimedFix();
      await cancelSprint(sprintId);
      expect((await heartbeatRun(run.runId)).cancelRequested).toBe(true);
      await complete(run.runId, {
        status: "cancelled",
        result: undefined,
        prNumber: undefined,
        prUrl: undefined,
        headSha: undefined,
        pushed: false,
      });
      expect((await getIncidentFix("auto:1")).state).toBe("cancelled");
    });

    test("it can be deleted once it is not live", async () => {
      const { deleteSprint, getIncidentFix } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      expect(await deleteSprint(sprintId)).toEqual({ deleted: true });
      expect(await SprintSlotModel.countDocuments()).toBe(0);
      expect(await refusal(getIncidentFix("auto:1"))).toMatchObject({
        status: 404,
      });
    });
  });

  describe("how it is going", () => {
    test("an unknown incident is a 404", async () => {
      const { queueIncidentFix, getIncidentFix } = await modules();
      await queueIncidentFix(input("auto:1"));
      for (const id of ["auto:2", "", "$ne"]) {
        expect(await refusal(getIncidentFix(id))).toMatchObject({
          status: 404,
        });
      }
    });

    test("queued, running once claimed, running once started", async () => {
      const { queueIncidentFix, getIncidentFix, startRun } = await modules();
      const { sprintId } = await queueIncidentFix(input());
      expect(await getIncidentFix("auto:1")).toEqual({
        sprintId,
        state: "queued",
      });
      const [run] = await claim();
      const runId = run?.runId ?? "";
      expect(await getIncidentFix("auto:1")).toMatchObject({
        sprintId,
        state: "running",
      });
      await startRun(runId, {
        baseSha: SHA,
        workspacePath: "/runs/x",
        runnerVersion: "1",
      });
      expect((await getIncidentFix("auto:1")).state).toBe("running");
    });

    test("succeeded carries the outcome, the summary and the pull request", async () => {
      const { getIncidentFix } = await modules();
      const { sprintId, run } = await claimedFix();
      await complete(run.runId);
      const fix = await getIncidentFix("auto:1");
      expect(fix).toMatchObject({
        sprintId,
        state: "succeeded",
        outcome: "fixed",
        summary: "Closed the pool on shutdown.",
        prUrl: PR_URL,
      });
      expect(fix.failure).toBeUndefined();
    });

    test("succeeded without a pull request carries none", async () => {
      const { getIncidentFix } = await modules();
      const { run } = await claimedFix();
      await complete(run.runId, {
        result: {
          ...FIXED,
          outcome: "could-not-reproduce",
          summary: "Every check passed.",
          before: [],
          after: [],
          changedAreas: [],
        },
        prNumber: undefined,
        prUrl: undefined,
        pushed: false,
      });
      const fix = await getIncidentFix("auto:1");
      expect(fix).toMatchObject({
        state: "succeeded",
        outcome: "could-not-reproduce",
        summary: "Every check passed.",
      });
      expect(fix.prUrl).toBeUndefined();
    });

    test("failed carries the failure and no outcome", async () => {
      const { getIncidentFix } = await modules();
      const { run } = await claimedFix();
      await complete(run.runId, failed);
      const fix = await getIncidentFix("auto:1");
      expect(fix).toMatchObject({
        state: "failed",
        failure: { code: "no-result", message: "wrote no result" },
      });
      expect(fix.outcome).toBeUndefined();
    });
  });

  describe("the routes", () => {
    const route = () => import("@/app/api/admin/sprints/incident-fixes/route");
    const post = async (body: unknown) =>
      (await route()).POST(
        new NextRequest(`${API}/incident-fixes`, {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
      );
    const get = async (query: string) =>
      (await route()).GET(new NextRequest(`${API}/incident-fixes${query}`));

    test("queues, then reads it back by incident id", async () => {
      const queued = await post(input("auto:a b&c=1"));
      expect(queued.ok).toBe(true);
      const { fix } = incidentFixResponseSchema.parse(await queued.json());
      expect(fix.state).toBe("queued");

      const read = await get(
        `?incidentId=${encodeURIComponent("auto:a b&c=1")}`,
      );
      expect(read.status).toBe(200);
      expect(incidentFixResponseSchema.parse(await read.json()).fix).toEqual(
        fix,
      );
    });

    test("answers 404 for an unknown incident and refuses a missing id", async () => {
      expect((await get("?incidentId=auto:9")).status).toBe(404);
      expect([400, 404]).toContain((await get("")).status);
    });

    test("answers 503 NOT_CONFIGURED without a model", async () => {
      delete process.env.INCIDENT_FIX_MODEL;
      const response = await post(input());
      expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).toContain("NOT_CONFIGURED");
    });

    test("refuses a body outside the contract and stores nothing", async () => {
      for (const body of [
        { ...input(), issueUrl: `https://github.com/${REPO}/pull/7` },
        { ...input(), incidentId: "" },
        {},
      ]) {
        expect((await post(body)).status).toBe(400);
      }
      expect(await SprintModel.countDocuments()).toBe(0);
    });

    test("refuses a caller who is not signed in", async () => {
      session = null;
      expect(await refusal(post(input()))).toBeInstanceOf(Refused);
      expect(await refusal(get("?incidentId=auto:1"))).toBeInstanceOf(Refused);
      expect(await SprintModel.countDocuments()).toBe(0);
    });
  });
});
