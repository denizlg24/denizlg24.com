import { describe, expect, test } from "bun:test";
import {
  VIVADO_FLOWS,
  VIVADO_JOB_STATUSES,
  type VivadoJob,
  type VivadoMetrics,
  type VivadoStage,
  vivadoJobListQuerySchema,
} from "@repo/schemas/cloud";
import { at, DAY, job, MINUTE, metrics, START, timing } from "./job.test-util";
import {
  appendPage,
  type CompareRow,
  compareJobs,
  currentStage,
  daysUntil,
  FLOW_LABEL,
  jobElapsedMs,
  jobFigures,
  jobListPath,
  jobTitle,
  jobTrend,
  mergeFirstPage,
  STATUS_LABEL,
  stageSegments,
  usageTone,
} from "./jobs";

const ids = (jobs: readonly { id: string }[]) =>
  jobs.map((entry) => Number.parseInt(entry.id, 16));

const stage = (
  id: string,
  status: VivadoStage["status"],
  from: number | null,
  to: number | null,
): VivadoStage => ({
  id,
  status,
  startedAt: from === null ? null : at(from),
  finishedAt: to === null ? null : at(to),
});

describe("labels", () => {
  test("no two flows and no two statuses read the same", () => {
    const flows = VIVADO_FLOWS.map((flow) => FLOW_LABEL[flow]);
    expect(new Set(flows).size).toBe(VIVADO_FLOWS.length);
    const statuses = VIVADO_JOB_STATUSES.map((status) => STATUS_LABEL[status]);
    expect(new Set(statuses).size).toBe(VIVADO_JOB_STATUSES.length);
  });

  test("a job is called by its label, else by its flow", () => {
    expect(jobTitle({ label: "try explore", flow: "impl" })).toBe(
      "try explore",
    );
    expect(jobTitle({ label: null, flow: "impl" })).toBe(FLOW_LABEL.impl);
  });
});

describe("jobElapsedMs", () => {
  test("a job that has not started has none", () => {
    expect(
      jobElapsedMs({ startedAt: null, finishedAt: null }, START),
    ).toBeNull();
  });

  test("a running job counts to now", () => {
    expect(
      jobElapsedMs({ startedAt: at(0), finishedAt: null }, START + MINUTE),
    ).toBe(MINUTE);
  });

  test("a finished job no longer counts", () => {
    expect(
      jobElapsedMs({ startedAt: at(0), finishedAt: at(MINUTE) }, START + DAY),
    ).toBe(MINUTE);
  });
});

describe("stages", () => {
  test("the current stage is the one running", () => {
    const running = stage("route_design", "running", MINUTE, null);
    expect(
      currentStage({
        stages: [stage("place_design", "done", 0, MINUTE), running],
      }),
    ).toEqual(running);
    expect(currentStage({ stages: [] })).toBeNull();
  });

  test("segments share out the measured time, a running stage up to now", () => {
    const segments = stageSegments(
      [
        stage("synth_design", "done", 0, 6 * MINUTE),
        stage("opt_design", "failed", null, null),
        stage("place_design", "running", 6 * MINUTE, null),
      ],
      START + 8 * MINUTE,
    );
    expect(segments.map(({ id, status, ms }) => [id, status, ms])).toEqual([
      ["synth_design", "done", 6 * MINUTE],
      ["opt_design", "failed", null],
      ["place_design", "running", 2 * MINUTE],
    ]);
    expect(segments[0]?.share).toBeCloseTo(0.75);
    expect(segments[1]?.share).toBe(0);
    expect(segments[2]?.share).toBeCloseTo(0.25);
  });

  test("stages that took no time have finite shares", () => {
    const segments = stageSegments([stage("a", "done", 0, 0)], START);
    expect(segments).toHaveLength(1);
    expect(Number.isFinite(segments[0]?.share)).toBe(true);
    expect(stageSegments([], START)).toEqual([]);
  });
});

describe("jobFigures", () => {
  test("a job without metrics has none", () => {
    expect(jobFigures(job(1))).toEqual({
      wnsNs: null,
      fmaxMhz: null,
      powerW: null,
      usage: {},
    });
  });

  test("the frequency is that of the clock with the least slack", () => {
    const figures = jobFigures(
      job(1, {
        metrics: metrics({
          timing: timing({
            wnsNs: 0.5,
            clocks: [
              { name: "idle", periodNs: 4, wnsNs: null, fmaxMhz: null },
              { name: "slow", periodNs: 20, wnsNs: 10, fmaxMhz: 100 },
              { name: "fast", periodNs: 5.5, wnsNs: 0.5, fmaxMhz: 200 },
            ],
          }),
          power: { totalW: 1.5, dynamicW: 1.3, staticW: 0.2, junctionC: 40 },
          utilization: [
            { resource: "LUT", used: 250, available: 1_000 },
            { resource: "BRAM", used: 0.5, available: 2 },
          ],
        }),
      }),
    );
    expect(figures).toEqual({
      wnsNs: 0.5,
      fmaxMhz: 200,
      powerW: 1.5,
      usage: {
        LUT: { used: 250, available: 1_000, ratio: 0.25 },
        BRAM: { used: 0.5, available: 2, ratio: 0.25 },
      },
    });
  });

  test("a resource the part does not have gives no infinite ratio", () => {
    const { usage } = jobFigures(
      job(1, {
        metrics: metrics({
          utilization: [{ resource: "URAM", used: 0, available: 0 }],
        }),
      }),
    );
    if (usage.URAM) expect(Number.isFinite(usage.URAM.ratio)).toBe(true);
  });
});

describe("jobListPath", () => {
  const read = (path: string) => {
    const url = new URL(path, "http://agent");
    return { path: url.pathname, query: Object.fromEntries(url.searchParams) };
  };

  test("carries the filter and the page", () => {
    expect(
      read(
        jobListPath(
          { project: "blinky", status: "failed", flow: "impl", q: "a&b c" },
          { limit: 20, before: "cursor/1" },
        ),
      ),
    ).toEqual({
      path: "/jobs",
      query: {
        project: "blinky",
        status: "failed",
        flow: "impl",
        q: "a&b c",
        limit: "20",
        before: "cursor/1",
      },
    });
  });

  test("leaves out what is not set, so the query is always valid", () => {
    const { path, query } = read(
      jobListPath({ project: null, status: null, q: null }, { before: null }),
    );
    expect(path).toBe("/jobs");
    for (const key of ["project", "status", "flow", "q", "before"])
      expect(query).not.toHaveProperty(key);
    expect(vivadoJobListQuerySchema.safeParse(query).success).toBe(true);
  });
});

describe("paging", () => {
  test("a fresh first page adds new jobs and keeps older pages", () => {
    const known = [5, 4, 3, 2, 1].map((n) => job(n));
    const merged = mergeFirstPage(known, {
      jobs: [job(7), job(6), job(5)],
      nextBefore: "5",
    });
    expect(ids(merged)).toEqual([7, 6, 5, 4, 3, 2, 1]);
  });

  test("it carries the newer state of a job", () => {
    const merged = mergeFirstPage([job(2, { status: "running" }), job(1)], {
      jobs: [job(2, { status: "failed" }), job(1)],
      nextBefore: null,
    });
    expect(merged.map((entry) => entry.status)).toEqual([
      "failed",
      "succeeded",
    ]);
  });

  test("a job missing from the page's range is gone", () => {
    const known = [5, 4, 3, 2, 1].map((n) => job(n));
    const merged = mergeFirstPage(known, {
      jobs: [job(5), job(3)],
      nextBefore: "3",
    });
    expect(ids(merged)).toEqual([5, 3, 2, 1]);
  });

  test("a first page that is also the last is all there is", () => {
    const known = [3, 2, 1].map((n) => job(n));
    expect(
      ids(mergeFirstPage(known, { jobs: [job(3)], nextBefore: null })),
    ).toEqual([3]);
    expect(mergeFirstPage(known, { jobs: [], nextBefore: null })).toEqual([]);
  });

  test("the next page goes behind, without repeats", () => {
    expect(ids(appendPage([job(4), job(3)], [job(3), job(2), job(1)]))).toEqual(
      [4, 3, 2, 1],
    );
    expect(ids(appendPage([], [job(1)]))).toEqual([1]);
    expect(ids(appendPage([job(1)], []))).toEqual([1]);
  });
});

describe("compareJobs", () => {
  const measured = (n: number, wnsNs: number, lut: number, totalW: number) =>
    job(n, {
      metrics: metrics({
        timing: timing({ wnsNs }),
        utilization: [{ resource: "LUT", used: lut, available: 1_000 }],
        power: { totalW, dynamicW: totalW, staticW: 0, junctionC: null },
      }),
    });
  const row = (rows: CompareRow[], label: RegExp) => {
    const found = rows.find((entry) => label.test(entry.label));
    if (!found) throw new Error(`no row ${label}`);
    return found;
  };

  test("more slack is better; more logic and more power are worse", () => {
    const rows = compareJobs(
      measured(1, -0.5, 100, 1),
      measured(2, 0.25, 200, 2),
    );
    const wns = row(rows, /^(WNS|.*slack)/i);
    expect(wns).toMatchObject({
      left: "−0.500",
      right: "+0.250",
      verdict: "better",
    });
    expect(wns.delta).toContain("+0.750");
    expect(row(rows, /^LUT\b/i).verdict).toBe("worse");
    expect(row(rows, /power/i).verdict).toBe("worse");
  });

  test("the other way round the verdicts turn", () => {
    const rows = compareJobs(
      measured(2, 0.25, 200, 2),
      measured(1, -0.5, 100, 1),
    );
    expect(row(rows, /^(WNS|.*slack)/i)).toMatchObject({ verdict: "worse" });
    expect(row(rows, /^(WNS|.*slack)/i).delta).toContain("−0.750");
    expect(row(rows, /^LUT\b/i).verdict).toBe("better");
    expect(row(rows, /power/i).verdict).toBe("better");
  });

  test("equal figures are the same", () => {
    const rows = compareJobs(
      measured(1, 0.1, 100, 1),
      measured(2, 0.1, 100, 1),
    );
    for (const label of [/^(WNS|.*slack)/i, /^LUT\b/i, /power/i])
      expect(row(rows, label).verdict).toBe("same");
  });

  test("a figure one side lacks has neither delta nor verdict", () => {
    const wns = row(
      compareJobs(job(1), measured(2, 0.1, 100, 1)),
      /^(WNS|.*slack)/i,
    );
    expect(wns.right).toBe("+0.100");
    expect(wns.delta).toBeNull();
    expect(wns.verdict).toBeNull();
  });

  test("figures neither job has are left out", () => {
    const labels = compareJobs(job(1), job(2)).map((entry) => entry.label);
    expect(labels.filter((label) => /WNS|LUT|power|DSP/i.test(label))).toEqual(
      [],
    );
  });
});

describe("jobTrend", () => {
  const ran = (
    n: number,
    from: VivadoMetrics["from"],
    overrides: Partial<VivadoJob> = {},
  ) =>
    job(n, {
      metrics: metrics({
        from,
        timing: timing({ wnsNs: n / 10 }),
        utilization: [{ resource: "LUT", used: n * 100, available: 1_000 }],
      }),
      ...overrides,
    });

  test("the furthest stage two runs reached, oldest first", () => {
    const trend = jobTrend([
      ran(5, "synth"),
      ran(4, "route"),
      ran(3, "synth"),
      ran(2, "place"),
      ran(1, "route"),
    ]);
    expect(trend?.from).toBe("route");
    expect(trend?.points.map((point) => point.wnsNs)).toEqual([0.1, 0.4]);
    expect(trend?.points.map((point) => point.lut)).toEqual([100, 400]);
    expect(ids(trend?.points ?? [])).toEqual([1, 4]);
  });

  test("one routed run does not outrank two estimates", () => {
    const trend = jobTrend([ran(3, "route"), ran(2, "synth"), ran(1, "synth")]);
    expect(trend?.from).toBe("synth");
    expect(ids(trend?.points ?? [])).toEqual([1, 2]);
  });

  test("runs that did not succeed are not charted", () => {
    expect(
      jobTrend([ran(2, "route", { status: "failed" }), ran(1, "route")]),
    ).toBeNull();
  });

  test("one run, or none, is no trend", () => {
    expect(jobTrend([])).toBeNull();
    expect(jobTrend([ran(1, "route")])).toBeNull();
    expect(jobTrend([job(2), job(1)])).toBeNull();
  });
});

describe("daysUntil", () => {
  test.each([
    [0, 0],
    [1, 1],
    [30, 30],
  ])("%d whole days ahead", (days, expected) => {
    expect(daysUntil(at(days * DAY), START)).toBe(expected);
  });

  test("a day gone by is not ahead", () => {
    expect(daysUntil(at(-DAY), START)).toBeLessThanOrEqual(0);
  });
});

describe("usageTone", () => {
  test("only ever gets worse with use", () => {
    const rank = { default: 0, warning: 1, critical: 2 };
    let worst = 0;
    for (let percent = 0; percent <= 150; percent++) {
      const next = rank[usageTone(percent / 100)];
      expect(next).toBeGreaterThanOrEqual(worst);
      worst = next;
    }
    expect(usageTone(0)).toBe("default");
    expect(usageTone(1.01)).toBe("critical");
  });
});
