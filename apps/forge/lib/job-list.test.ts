import { describe, expect, it } from "bun:test";
import {
  HOST_JOB_STATUSES,
  type HostJob,
  type HostJobStatus,
  type HostJobUsage,
  isHostJobActive,
} from "@repo/schemas/cloud";

import {
  filterJobs,
  groupJobs,
  hasActiveJob,
  type JobFilter,
  type JobSort,
  jobSortValue,
  mergeJobPages,
} from "./job-list";

const NOW = Date.parse("2027-01-02T12:00:00Z");

function jobId(digit: string): string {
  return digit.repeat(32);
}

function job(overrides: Partial<HostJob> = {}): HostJob {
  return {
    id: jobId("a"),
    workspaceId: "models",
    command: "python train.py",
    label: null,
    status: "succeeded",
    position: null,
    waitingFor: null,
    cpus: 4,
    memoryGb: 8,
    weight: 100,
    timeoutMinutes: 1_440,
    interactive: false,
    resume: false,
    attempts: 1,
    paused: false,
    progressRule: null,
    progress: null,
    usage: null,
    createdAt: "2027-01-02T08:00:00Z",
    startedAt: "2027-01-02T09:00:00Z",
    finishedAt: "2027-01-02T10:00:00Z",
    exitCode: 0,
    error: null,
    retryOf: null,
    ...overrides,
  };
}

function usage(overrides: Partial<HostJobUsage> = {}): HostJobUsage {
  return {
    cpus: 1,
    cpuSeconds: 10,
    memoryBytes: 100,
    memoryPeakBytes: 200,
    ...overrides,
  };
}

function ids(jobs: readonly HostJob[]): string[] {
  return jobs.map(({ id }) => id);
}

describe("filterJobs", () => {
  const training = job({
    id: jobId("1"),
    label: "Nightly Training",
    status: "running",
    finishedAt: null,
  });
  const proof = job({
    id: jobId("2"),
    workspaceId: "Proofs",
    command: "lake build",
    status: "failed",
    error: "Out of memory",
  });
  const build = job({ id: jobId("3"), command: "make all" });
  const all = [training, proof, build];

  function found(filter: Partial<JobFilter>): string[] {
    return ids(
      filterJobs(all, { query: "", statuses: [], workspaces: [], ...filter }),
    );
  }

  it("keeps every job in order without a filter", () => {
    expect(found({})).toEqual(ids(all));
    expect(found({ query: "   " })).toEqual(ids(all));
  });

  it("keeps the listed statuses", () => {
    expect(found({ statuses: ["failed"] })).toEqual([proof.id]);
    expect(found({ statuses: ["succeeded", "running"] })).toEqual([
      training.id,
      build.id,
    ]);
  });

  it("keeps the listed workspaces", () => {
    expect(found({ workspaces: ["Proofs"] })).toEqual([proof.id]);
    expect(found({ workspaces: ["elsewhere"] })).toEqual([]);
  });

  it("needs status, workspace and search to hold together", () => {
    expect(
      found({ statuses: ["succeeded"], workspaces: ["models"], query: "make" }),
    ).toEqual([build.id]);
    expect(found({ statuses: ["failed"], workspaces: ["models"] })).toEqual([]);
  });

  it.each([
    ["the label", "nightly", training.id],
    ["the command", "LAKE", proof.id],
    ["the workspace", "proofs", proof.id],
    ["the id", "3333", build.id],
    ["the error", "out", proof.id],
    ["the status name", "FAILED", proof.id],
  ])("searches %s in any case", (_name, query, id) => {
    expect(found({ query })).toEqual([id]);
  });

  it("still searches the command of a job with a label", () => {
    expect(found({ query: "train.py nightly" })).toEqual([training.id]);
  });

  it("needs every word, each in any field and in any order", () => {
    expect(found({ query: "  memory   lake " })).toEqual([proof.id]);
    expect(found({ query: "lake nightly" })).toEqual([]);
  });
});

describe("groupJobs", () => {
  it("puts queued jobs by position and keeps the order of the rest", () => {
    const jobs = [
      job({ id: jobId("1"), status: "failed" }),
      job({ id: jobId("2"), status: "queued", position: 10 }),
      job({ id: jobId("3"), status: "running" }),
      job({ id: jobId("4"), status: "queued", position: 2 }),
      job({ id: jobId("5"), status: "succeeded" }),
      job({ id: jobId("6"), status: "queued", position: 1 }),
      job({ id: jobId("7"), status: "running" }),
      job({ id: jobId("8"), status: "interrupted" }),
      job({ id: jobId("9"), status: "cancelled" }),
    ];
    const groups = groupJobs(jobs);
    expect(ids(groups.running)).toEqual([jobId("3"), jobId("7")]);
    expect(ids(groups.queued)).toEqual([jobId("6"), jobId("4"), jobId("2")]);
    expect(ids(groups.finished)).toEqual([
      jobId("1"),
      jobId("5"),
      jobId("8"),
      jobId("9"),
    ]);
  });

  it("leaves its input as it was", () => {
    const jobs = [
      job({ id: jobId("1"), status: "queued", position: 2 }),
      job({ id: jobId("2"), status: "queued", position: 1 }),
    ];
    groupJobs(jobs);
    expect(ids(jobs)).toEqual([jobId("1"), jobId("2")]);
  });

  it("gives three empty groups for no jobs", () => {
    expect(groupJobs([])).toEqual({ running: [], queued: [], finished: [] });
  });
});

describe("mergeJobPages", () => {
  const first = job({ id: jobId("1") });
  const second = job({ id: jobId("2"), status: "running" });
  const secondLater = job({ id: jobId("2"), status: "failed" });
  const third = job({ id: jobId("3") });

  it("joins pages in order with the last page's total", () => {
    expect(
      mergeJobPages([
        { jobs: [first, second], total: 3 },
        { jobs: [third], total: 4 },
      ]),
    ).toEqual({ jobs: [first, second, third], total: 4 });
  });

  it("keeps the first reading of a job that comes twice", () => {
    expect(
      mergeJobPages([
        { jobs: [first, second], total: 3 },
        { jobs: [secondLater, third], total: 3 },
      ]).jobs,
    ).toEqual([first, second, third]);
  });

  it("is empty without pages", () => {
    expect(mergeJobPages([])).toEqual({ jobs: [], total: 0 });
  });
});

describe("jobSortValue", () => {
  /** Below zero when `a` sorts before `b`. */
  function order(a: HostJob, b: HostJob, key: JobSort): number {
    const left = jobSortValue(a, key, NOW);
    const right = jobSortValue(b, key, NOW);
    if (typeof left === "number" && typeof right === "number") {
      return Math.sign(left - right);
    }
    if (typeof left === "string" && typeof right === "string") {
      return left < right ? -1 : left > right ? 1 : 0;
    }
    throw new Error(`cannot compare ${left} with ${right}`);
  }

  it("sorts jobs by their title", () => {
    expect(
      order(
        job({ label: "alpha", command: "z" }),
        job({ label: null, command: "set -e\nbeta" }),
        "job",
      ),
    ).toBe(-1);
  });

  it("tells every status apart", () => {
    const values = HOST_JOB_STATUSES.map((status) =>
      jobSortValue(job({ status }), "status", NOW),
    );
    expect(values).not.toContain(null);
    expect(new Set(values).size).toBe(HOST_JOB_STATUSES.length);
  });

  it("sorts time by how long a job ran", () => {
    const short = job({
      startedAt: "2027-01-02T09:50:00Z",
      finishedAt: "2027-01-02T10:00:00Z",
    });
    const long = job({
      startedAt: "2027-01-01T00:00:00Z",
      finishedAt: "2027-01-01T09:00:00Z",
    });
    const running = job({
      status: "running",
      startedAt: "2027-01-02T11:00:00Z",
      finishedAt: null,
    });
    expect(order(short, long, "time")).toBe(-1);
    expect(order(short, running, "time")).toBe(-1);
    expect(order(running, long, "time")).toBe(-1);
  });

  it("sorts memory by the peak, not by the last reading", () => {
    expect(
      order(
        job({ usage: usage({ memoryBytes: 900, memoryPeakBytes: 1_000 }) }),
        job({ usage: usage({ memoryBytes: 1, memoryPeakBytes: 20_000 }) }),
        "memory",
      ),
    ).toBe(-1);
  });

  it("sorts by the moment a job finished, across UTC offsets", () => {
    expect(
      order(
        job({ finishedAt: "2027-01-02T13:00:00+05:00" }),
        job({ finishedAt: "2027-01-02T10:00:00Z" }),
        "finished",
      ),
    ).toBe(-1);
  });

  it("is null for what is not known", () => {
    const queued = job({
      status: "queued",
      position: 1,
      startedAt: null,
      finishedAt: null,
      usage: null,
      exitCode: null,
    });
    expect(jobSortValue(queued, "time", NOW)).toBeNull();
    expect(jobSortValue(queued, "memory", NOW)).toBeNull();
    expect(jobSortValue(queued, "finished", NOW)).toBeNull();
  });
});

describe("hasActiveJob", () => {
  it.each(HOST_JOB_STATUSES.map((status): [HostJobStatus] => [status]))(
    "knows whether %s is active",
    (status) => {
      expect(hasActiveJob([job(), job({ status })])).toBe(
        isHostJobActive(status),
      );
    },
  );

  it("is false for no jobs and before the first answer", () => {
    expect(hasActiveJob([])).toBe(false);
    expect(hasActiveJob(undefined)).toBe(false);
  });
});
