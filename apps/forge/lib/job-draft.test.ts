import { describe, expect, it } from "bun:test";
import { createHostJobInputSchema, type HostJob } from "@repo/schemas/cloud";

import {
  checkDraft,
  checkLabel,
  checkLimit,
  checkProgressRule,
  type DraftIssues,
  draftFromJob,
  emptyDraft,
  type JobDraft,
  type JobPool,
} from "./job-draft";
import { parseMinutes } from "./job-format";

const POOL: JobPool = { cpus: 16, memoryGb: 48 };

function job(overrides: Partial<HostJob> = {}): HostJob {
  return {
    id: "a".repeat(32),
    workspaceId: "models",
    command: "python train.py",
    label: null,
    status: "failed",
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
    exitCode: 1,
    error: null,
    retryOf: null,
    ...overrides,
  };
}

function draft(overrides: Partial<JobDraft> = {}): JobDraft {
  return { ...emptyDraft("models"), command: "make all", ...overrides };
}

/** What the API would make of a draft, defaults filled in. */
function accepted(from: JobDraft, pool: JobPool | null = POOL) {
  const result = checkDraft(from, pool);
  if ("issues" in result) {
    throw new Error(`refused: ${JSON.stringify(result.issues)}`);
  }
  return createHostJobInputSchema.parse(result.input);
}

function issuesOf(from: JobDraft, pool: JobPool | null = POOL): DraftIssues {
  const result = checkDraft(from, pool);
  if ("input" in result) throw new Error("expected issues");
  return result.issues;
}

describe("emptyDraft", () => {
  it("is the schema's defaults as text", () => {
    const defaults = createHostJobInputSchema.parse({
      workspaceId: "w",
      command: "c",
    });
    const empty = emptyDraft();
    expect(empty.cpus).toBe(String(defaults.cpus));
    expect(empty.memoryGb).toBe(String(defaults.memoryGb));
    expect(empty.weight).toBe(String(defaults.weight));
    expect(parseMinutes(empty.timeout)).toBe(defaults.timeoutMinutes);
    expect(empty.interactive).toBe(defaults.interactive);
    expect(empty.resume).toBe(defaults.resume);
    expect(empty.front).toBe(defaults.front);
  });

  it("leaves every text without a default empty", () => {
    expect(emptyDraft()).toMatchObject({
      workspaceId: "",
      command: "",
      label: "",
      template: "",
      total: "",
    });
  });

  it("starts in the workspace it is given", () => {
    expect(emptyDraft("models").workspaceId).toBe("models");
  });
});

describe("draftFromJob", () => {
  it("gives a plain job's settings back", () => {
    expect(accepted(draftFromJob(job()), null)).toEqual({
      workspaceId: "models",
      command: "python train.py",
      cpus: 4,
      memoryGb: 8,
      weight: 100,
      timeoutMinutes: 1_440,
      interactive: false,
      resume: false,
      front: false,
    });
  });

  it("gives every setting of a job back", () => {
    const from = job({
      workspaceId: "Run_2.1",
      command: "#!/bin/bash\nset -e\n\n  python train.py",
      label: "Nightly run",
      cpus: 64,
      memoryGb: 512,
      weight: 10_000,
      timeoutMinutes: 14 * 24 * 60 - 1,
      interactive: true,
      resume: true,
      progressRule: { template: "layer {done}", total: 36 },
    });
    expect(accepted(draftFromJob(from), null)).toEqual({
      workspaceId: "Run_2.1",
      command: "#!/bin/bash\nset -e\n\n  python train.py",
      label: "Nightly run",
      cpus: 64,
      memoryGb: 512,
      weight: 10_000,
      timeoutMinutes: 20_159,
      interactive: true,
      resume: true,
      progressRule: { template: "layer {done}", total: 36 },
      front: false,
    });
  });

  it.each([
    { template: "step {done}/{total}", total: null },
    { template: "step {done}/{total}", total: 500 },
    { template: "loss at {done}", total: 0.5 },
    { template: "row {done}", total: 1_234_567 },
    { template: "  indented {done} ", total: 3 },
  ])("gives the progress rule %o back", (progressRule) => {
    expect(
      accepted(draftFromJob(job({ progressRule })), null).progressRule,
    ).toEqual(progressRule);
  });

  it("never goes to the front", () => {
    expect(draftFromJob(job({ status: "queued", position: 1 })).front).toBe(
      false,
    );
  });
});

describe("checkLimit", () => {
  it.each(["cpus", "memoryGb", "weight", "timeoutMinutes"] as const)(
    "needs %s",
    (field) => {
      expect(checkLimit(field, "")).toEqual({ issue: "Required" });
      expect(checkLimit(field, "  ")).toEqual({ issue: "Required" });
    },
  );

  it.each([
    ["cpus", "1", 1],
    ["cpus", "64", 64],
    ["memoryGb", "1", 1],
    ["memoryGb", "512", 512],
    ["weight", "1", 1],
    ["weight", "10000", 10_000],
    ["timeoutMinutes", "1", 1],
    ["timeoutMinutes", "1.5h", 90],
    ["timeoutMinutes", "0.01h", 1],
    ["timeoutMinutes", "1d 12h", 2_160],
    ["timeoutMinutes", "14d", 20_160],
  ] as const)("takes %s of %s", (field, text, value) => {
    expect(checkLimit(field, text)).toEqual({ value });
  });

  it.each([
    ["cpus", "0"],
    ["cpus", "65"],
    ["cpus", "-1"],
    ["cpus", "4.5"],
    ["cpus", "four"],
    ["memoryGb", "0"],
    ["memoryGb", "513"],
    ["memoryGb", "8.5"],
    ["memoryGb", "8 GB"],
    ["weight", "0"],
    ["weight", "10001"],
    ["weight", "1.5"],
    ["timeoutMinutes", "0"],
    ["timeoutMinutes", "14d 1m"],
    ["timeoutMinutes", "soon"],
    ["timeoutMinutes", "0.001h"],
  ] as const)("refuses %s of %s", (field, text) => {
    expect(checkLimit(field, text)).toEqual({ issue: expect.any(String) });
  });

  it("takes as much as the pool has", () => {
    expect(checkLimit("cpus", "16", 16)).toEqual({ value: 16 });
  });

  it("names the pool's size above it, even past the schema's bounds", () => {
    expect(checkLimit("cpus", "17", 16)).toEqual({
      issue: "The pool has 16",
    });
    expect(checkLimit("cpus", "100", 16)).toEqual({
      issue: "The pool has 16",
    });
  });

  it("names the pool's memory above it", () => {
    expect(checkLimit("memoryGb", "49", 48)).toEqual({
      issue: expect.stringMatching(/^The pool has 48\b/),
    });
  });
});

describe("checkProgressRule", () => {
  it("is no rule when both fields are empty", () => {
    expect(checkProgressRule("", "")).toEqual({ rule: null });
  });

  it("takes a count with a total", () => {
    expect(checkProgressRule("layer {done}", "40")).toEqual({
      rule: { template: "layer {done}", total: 40 },
    });
  });

  it("needs no total when the line says it", () => {
    expect(checkProgressRule("step {done}/{total}", "")).toEqual({
      rule: { template: "step {done}/{total}", total: null },
    });
  });

  it("reports a total alone on the template", () => {
    expect(checkProgressRule("", "40")).toEqual({
      issues: { template: expect.any(String) },
    });
  });

  it("reports a missing total on the total", () => {
    expect(checkProgressRule("layer {done}", "")).toEqual({
      issues: { total: expect.any(String) },
    });
  });

  it.each(["abc", "4x", "0", "-1"])("refuses a total of %s", (total) => {
    expect(checkProgressRule("layer {done}", total)).toEqual({
      issues: { total: expect.any(String) },
    });
  });

  it.each(["layer", "{done} of {done}", `{done}${"x".repeat(195)}`])(
    "refuses the template %s",
    (template) => {
      expect(checkProgressRule(template, "40")).toEqual({
        issues: { template: expect.any(String) },
      });
    },
  );
});

describe("checkLabel", () => {
  it.each(["", "   "])("clears the label for %j", (text) => {
    expect(checkLabel(text)).toEqual({ label: null });
  });

  it("trims", () => {
    expect(checkLabel("  Nightly run ")).toEqual({ label: "Nightly run" });
  });

  it("takes 120 characters after trimming and no more", () => {
    const longest = "x".repeat(120);
    expect(checkLabel(longest)).toEqual({ label: longest });
    expect(checkLabel(` ${longest} `)).toEqual({ label: longest });
    expect(checkLabel(`${longest}x`)).toEqual({ issue: expect.any(String) });
  });
});

describe("checkDraft", () => {
  it("takes a workspace and a command with the defaults", () => {
    expect(accepted(draft())).toEqual(
      createHostJobInputSchema.parse({
        workspaceId: "models",
        command: "make all",
      }),
    );
  });

  it("takes everything a form can hold", () => {
    expect(
      accepted(
        draft({
          label: " Nightly ",
          cpus: "16",
          memoryGb: "48",
          weight: "50",
          timeout: "1.5h",
          interactive: true,
          resume: true,
          front: true,
          template: "step {done}/{total}",
        }),
      ),
    ).toEqual({
      workspaceId: "models",
      command: "make all",
      label: "Nightly",
      cpus: 16,
      memoryGb: 48,
      weight: 50,
      timeoutMinutes: 90,
      interactive: true,
      resume: true,
      front: true,
      progressRule: { template: "step {done}/{total}", total: null },
    });
  });

  const wrong: [keyof JobDraft, Partial<JobDraft>][] = [
    ["workspaceId", { workspaceId: "" }],
    ["workspaceId", { workspaceId: "../etc" }],
    ["command", { command: "  \n " }],
    ["command", { command: "x".repeat(20_001) }],
    ["label", { label: "x".repeat(121) }],
    ["cpus", { cpus: "17" }],
    ["memoryGb", { memoryGb: "49" }],
    ["weight", { weight: "0" }],
    ["timeout", { timeout: "soon" }],
    ["template", { total: "40" }],
    ["total", { template: "layer {done}" }],
  ];

  it.each(wrong)("reports a wrong %s on its own field: %o", (field, values) => {
    expect(issuesOf(draft(values))).toEqual({ [field]: expect.any(String) });
  });

  it("reports every wrong field at once", () => {
    const issues = issuesOf(
      draft({
        workspaceId: "",
        command: "",
        cpus: "",
        timeout: "",
        template: "layer",
        total: "4",
      }),
    );
    expect(Object.keys(issues).sort()).toEqual([
      "command",
      "cpus",
      "template",
      "timeout",
      "workspaceId",
    ]);
    expect(issues.cpus).toBe("Required");
  });

  it("holds only the schema's bounds while the pool is unknown", () => {
    expect(
      accepted(draft({ cpus: "64", memoryGb: "512" }), null),
    ).toMatchObject({ cpus: 64, memoryGb: 512 });
    expect(Object.keys(issuesOf(draft({ cpus: "65" }), null))).toEqual([
      "cpus",
    ]);
  });
});
