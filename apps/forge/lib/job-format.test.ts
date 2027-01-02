import { describe, expect, it } from "bun:test";
import {
  HOST_JOB_STATUSES,
  type HostJob,
  type HostJobUsage,
} from "@repo/schemas/cloud";

import {
  etaParts,
  formatCores,
  formatMinutes,
  formatProgressCount,
  formatProgressPercent,
  formatSpan,
  jobCores,
  jobElapsedMs,
  jobTitle,
  memoryPercent,
  outcomeLabel,
  parseMinutes,
  progressRatio,
  STATUS_LABEL,
  waitReason,
} from "./job-format";

const DASH = /^[-–—]$/;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

const STARTED_AT = "2027-01-02T10:00:00.000Z";
const STARTED = Date.parse(STARTED_AT);

function after(ms: number): string {
  return new Date(STARTED + ms).toISOString();
}

function usage(overrides: Partial<HostJobUsage> = {}): HostJobUsage {
  return {
    cpus: 3.5,
    cpuSeconds: 120,
    memoryBytes: GIB,
    memoryPeakBytes: 2 * GIB,
    ...overrides,
  };
}

function title(command: string, label: string | null = null): string {
  return jobTitle({ label, command });
}

describe("jobTitle", () => {
  it("is the label when there is one", () => {
    expect(title("python train.py", "Nightly run")).toBe("Nightly run");
  });

  it("is the command when it is one line", () => {
    expect(title("python train.py --epochs 3")).toBe(
      "python train.py --epochs 3",
    );
  });

  it.each([
    ["blank lines", "\n   \nmake all"],
    ["a comment", "# builds everything\nmake all"],
    ["a shebang", "#!/usr/bin/env bash\nmake all"],
    ["set options", "set -euo pipefail\nmake all"],
    ["an export", "export CC=clang\nmake all"],
    ["an export with a quoted value", 'export FLAGS="-O2 -g"\nmake all'],
    ["a bare cd", "cd build\nmake all"],
    ["a bare cd into a path", "cd runs/2027-01\nmake all"],
  ])("skips %s", (_name, command) => {
    expect(title(command)).toBe("make all");
  });

  it("skips a whole preamble and stops at the first real line", () => {
    const command = [
      "#!/bin/bash",
      "set -e",
      "",
      "# setup",
      "export SEED=7",
      "cd model",
      "python train.py",
      "python report.py",
    ].join("\n");
    expect(title(command)).toBe("python train.py");
  });

  it.each([
    "cd build && make all",
    "cdk deploy",
    "setsid ./server",
    "exportfs -a",
  ])("does not skip %s", (line) => {
    expect(title(`${line}\necho later`)).toBe(line);
  });

  it("falls back to the first line that is not blank", () => {
    expect(title("\n# only notes\nset -e\ncd build")).toBe("# only notes");
  });
});

describe("jobElapsedMs", () => {
  it("runs from start to finish, whatever the time now", () => {
    expect(
      jobElapsedMs(
        { startedAt: STARTED_AT, finishedAt: after(90 * SECOND) },
        STARTED + DAY,
      ),
    ).toBe(90 * SECOND);
  });

  it("runs to now while unfinished", () => {
    expect(
      jobElapsedMs(
        { startedAt: STARTED_AT, finishedAt: null },
        STARTED + 5_500,
      ),
    ).toBe(5_500);
  });

  it("is null for a job that never started", () => {
    expect(
      jobElapsedMs({ startedAt: null, finishedAt: null }, STARTED),
    ).toBeNull();
    expect(
      jobElapsedMs({ startedAt: null, finishedAt: STARTED_AT }, STARTED),
    ).toBeNull();
  });

  it("is never negative", () => {
    expect(
      jobElapsedMs({ startedAt: STARTED_AT, finishedAt: null }, STARTED - 1),
    ).toBe(0);
    expect(
      jobElapsedMs(
        { startedAt: STARTED_AT, finishedAt: after(-MINUTE) },
        STARTED,
      ),
    ).toBe(0);
  });
});

describe("formatSpan", () => {
  it.each([
    [0, "0s"],
    [42 * SECOND, "42s"],
    [12 * MINUTE + 5 * SECOND, "12m 05s"],
    [3 * HOUR + 12 * MINUTE, "3h 12m"],
    [3 * HOUR + 12 * MINUTE + 20 * SECOND, "3h 12m"],
    [3 * DAY + 4 * HOUR, "3d 4h"],
    [3 * DAY + 4 * HOUR + 10 * MINUTE, "3d 4h"],
    [13 * DAY + 23 * HOUR, "13d 23h"],
  ])("writes %d ms as %s", (ms, text) => {
    expect(formatSpan(ms)).toBe(text);
  });

  it("is a dash for null", () => {
    expect(formatSpan(null)).toMatch(DASH);
  });

  it.each([MINUTE, HOUR, DAY])(
    "carries into the next unit around %d ms",
    (edge) => {
      for (const ms of [edge - 1, edge - 400, edge, edge + 1]) {
        const text = formatSpan(ms);
        expect(text).not.toMatch(/\b60s|\b60m|\b24h/);
        expect(text.split(" ").length).toBeLessThanOrEqual(2);
      }
    },
  );
});

describe("formatMinutes", () => {
  it.each([
    [0, "0m"],
    [1, "1m"],
    [59, "59m"],
    [60, "1h"],
    [90, "1h 30m"],
    [1_440, "1d"],
    [1_441, "1d 1m"],
    [1_500, "1d 1h"],
    [1_530, "1d 1h 30m"],
    [20_160, "14d"],
  ])("writes %d as %s", (minutes, text) => {
    expect(formatMinutes(minutes)).toBe(text);
  });
});

describe("parseMinutes", () => {
  it.each([
    ["90", 90],
    ["90m", 90],
    ["1.5h", 90],
    ["1d 12h", 2_160],
    ["1h 30m", 90],
    ["2d", 2_880],
    ["1D 12H", 2_160],
    ["1d12h", 2_160],
    ["  1 d  12 h ", 2_160],
    ["0.5d", 720],
    // 1.1 * 60 and 2.3 * 60 are not whole in floating point.
    ["1.1h", 66],
    ["2.3h", 138],
  ])("reads %j as %d", (text, minutes) => {
    expect(parseMinutes(text)).toBe(minutes);
  });

  it.each(["", "   ", "abc", "h", "-5", "10s", "1w", "1h x", "1.h.5", "1,5h"])(
    "is null for %j",
    (text) => {
      expect(parseMinutes(text)).toBeNull();
    },
  );

  it.each([
    ["0.01h", 1], // 0.6 min
    ["0.001h", 0], // 0.06 min
    ["1.01h", 61], // 60.6 min
    ["1.02h", 61], // 61.2 min
    ["0.001d", 1], // 1.44 min
  ])("rounds %s to the nearest whole minute, %d", (text, minutes) => {
    expect(parseMinutes(text)).toBe(minutes);
  });

  it("reads back everything formatMinutes writes", () => {
    for (let minutes = 0; minutes <= 20_160; minutes += 1) {
      const read = parseMinutes(formatMinutes(minutes));
      if (read !== minutes) {
        throw new Error(`${minutes} came back as ${read}`);
      }
    }
  });
});

describe("progressRatio", () => {
  it.each([
    [0, 10, 0],
    [5, 10, 0.5],
    [10, 10, 1],
    [11, 10, 1],
  ])("%d of %d is %d", (done, total, ratio) => {
    expect(progressRatio({ done, total })).toBe(ratio);
  });

  it("is null without progress", () => {
    expect(progressRatio(null)).toBeNull();
  });
});

describe("formatProgressPercent", () => {
  it.each([
    [1, "100%"],
    [0.9999, "99%"],
    [0.999, "99%"],
    [0.5, "50%"],
    [0.1, "10%"],
    [0.109, "10%"],
    [0.0999, "9.9%"],
    [0.0456, "4.5%"],
  ])("writes %d as %s", (ratio, text) => {
    expect(formatProgressPercent(ratio)).toBe(text);
  });

  it("is zero at the start", () => {
    expect(formatProgressPercent(0)).toMatch(/^0(\.0)?%$/);
  });

  it("is a dash for null", () => {
    expect(formatProgressPercent(null)).toMatch(DASH);
  });

  it("writes n of 100 as n percent", () => {
    for (let done = 10; done <= 100; done += 1) {
      expect(formatProgressPercent(progressRatio({ done, total: 100 }))).toBe(
        `${done}%`,
      );
    }
  });

  it("writes n of 1000 as tenths of a percent below ten percent", () => {
    for (let done = 1; done < 100; done += 1) {
      const text = `${Math.floor(done / 10)}.${done % 10}%`;
      expect(formatProgressPercent(progressRatio({ done, total: 1_000 }))).toBe(
        text,
      );
    }
  });
});

describe("formatProgressCount", () => {
  it("groups thousands on both sides", () => {
    expect(formatProgressCount({ done: 1_240, total: 2_000 })).toBe(
      "1,240 / 2,000",
    );
  });

  it("leaves small counts alone", () => {
    expect(formatProgressCount({ done: 0, total: 999 })).toBe("0 / 999");
  });
});

describe("etaParts", () => {
  // Built from local parts, so they mean the same in every time zone.
  const monday = new Date(2027, 0, 4, 10, 0, 0);

  function parts(eta: Date, now = monday): { left: string; at: string } {
    const found = etaParts(eta.toISOString(), now.getTime());
    if (found === null) throw new Error("expected an estimate");
    return found;
  }

  it("is null without an estimate", () => {
    expect(etaParts(null, monday.getTime())).toBeNull();
    expect(etaParts(undefined, monday.getTime())).toBeNull();
  });

  it("gives the time left and the clock time today", () => {
    const { left, at } = parts(new Date(2027, 0, 4, 11, 30, 0));
    expect(left).toContain("1h 30m");
    expect(at).toContain("11:30");
    expect(at).not.toMatch(/Mon|Jan/);
  });

  it("adds the weekday tomorrow", () => {
    const { left, at } = parts(new Date(2027, 0, 5, 11, 30, 0));
    expect(left).toContain("1d 1h");
    expect(at).toContain("11:30");
    expect(at).toContain("Tue");
  });

  it("adds the weekday just past midnight", () => {
    const { at } = parts(
      new Date(2027, 0, 5, 0, 15, 0),
      new Date(2027, 0, 4, 23, 30, 0),
    );
    expect(at).toContain("Tue");
  });

  it("still uses the weekday six days ahead", () => {
    expect(parts(new Date(2027, 0, 10, 10, 0, 0)).at).toContain("Sun");
  });

  it("uses the date a week ahead, where the weekday would be today's", () => {
    const { at } = parts(new Date(2027, 0, 11, 10, 30, 0));
    expect(at).toMatch(/\b11\b/);
  });

  it("counts calendar days, not spans of 24 hours", () => {
    // 6 days and 13 hours ahead, yet the sixth day.
    expect(parts(new Date(2027, 0, 10, 23, 0, 0)).at).toContain("Sun");
    // An hour short of 7 days, yet the seventh day.
    const { at } = parts(new Date(2027, 0, 11, 9, 0, 0));
    expect(at).toMatch(/\b11\b/);
    expect(at).not.toContain("Mon");
  });

  it("is due once the time has passed", () => {
    expect(parts(new Date(2027, 0, 4, 9, 59, 0)).left).toBe("due");
    expect(parts(new Date(2027, 0, 3, 9, 0, 0)).left).toBe("due");
  });
});

describe("jobCores", () => {
  it("is the current use while running", () => {
    expect(
      jobCores(
        {
          status: "running",
          usage: usage({ cpus: 3.5, cpuSeconds: 120 }),
          startedAt: STARTED_AT,
          finishedAt: null,
        },
        STARTED + MINUTE,
      ),
    ).toBe(3.5);
  });

  it("is the average once the job has ended", () => {
    expect(
      jobCores(
        {
          status: "succeeded",
          usage: usage({ cpus: 0, cpuSeconds: 120 }),
          startedAt: STARTED_AT,
          finishedAt: after(MINUTE),
        },
        STARTED + DAY,
      ),
    ).toBeCloseTo(2, 10);
  });

  it("is null without usage", () => {
    for (const status of ["running", "failed"] as const) {
      expect(
        jobCores(
          {
            status,
            usage: null,
            startedAt: STARTED_AT,
            finishedAt: status === "failed" ? after(MINUTE) : null,
          },
          STARTED + MINUTE,
        ),
      ).toBeNull();
    }
  });

  it("is null without elapsed time", () => {
    for (const startedAt of [null, STARTED_AT]) {
      expect(
        jobCores(
          {
            status: "failed",
            usage: usage(),
            startedAt,
            finishedAt: STARTED_AT,
          },
          STARTED + MINUTE,
        ),
      ).toBeNull();
    }
  });
});

describe("formatCores", () => {
  it.each([
    [0, "0.0"],
    [2, "2.0"],
    [2.34, "2.3"],
    [2.36, "2.4"],
    [15.98, "16.0"],
  ])("writes %d as %s", (cores, text) => {
    expect(formatCores(cores)).toBe(text);
  });

  it("is a dash for null", () => {
    expect(formatCores(null)).toMatch(DASH);
  });
});

describe("memoryPercent", () => {
  it.each([
    [0, 8, 0],
    [4 * GIB, 8, 50],
    [GIB, 1, 100],
  ])("%d bytes of %d GB is %d", (bytes, limit, percent) => {
    expect(memoryPercent(bytes, limit)).toBeCloseTo(percent, 10);
  });
});

describe("waitReason", () => {
  it.each([
    ["cpus", "Waits for CPUs"],
    ["memory", "Waits for memory"],
    ["disk", "Waits for disk"],
    ["clone", "Waits for the clone"],
    [null, null],
  ] as const)("for %p is %p", (waitingFor, reason) => {
    expect(waitReason({ status: "queued", waitingFor }, false)).toBe(reason);
  });

  it("names a paused queue before anything else", () => {
    expect(waitReason({ status: "queued", waitingFor: "cpus" }, true)).toBe(
      "Queue paused",
    );
    expect(waitReason({ status: "queued", waitingFor: null }, true)).toBe(
      "Queue paused",
    );
  });

  it("is null for a job that is not queued", () => {
    for (const status of HOST_JOB_STATUSES) {
      if (status === "queued") continue;
      expect(waitReason({ status, waitingFor: "cpus" }, true)).toBeNull();
    }
  });
});

describe("outcomeLabel", () => {
  const cases: [Pick<HostJob, "status" | "exitCode">, string][] = [
    [{ status: "failed", exitCode: 2 }, "Failed · exit 2"],
    [{ status: "failed", exitCode: null }, "Failed"],
    [{ status: "succeeded", exitCode: 0 }, "Succeeded"],
  ];

  it.each(cases)("for %o is %s", (job, text) => {
    expect(outcomeLabel(job)).toBe(text);
  });

  it("adds the exit code to any status", () => {
    for (const status of HOST_JOB_STATUSES) {
      expect(outcomeLabel({ status, exitCode: 137 })).toBe(
        `${STATUS_LABEL[status]} · exit 137`,
      );
    }
  });
});
