import { describe, expect, test } from "bun:test";
import {
  claimedRunSchema,
  createSprintSchema,
  createSprintSlotSchema,
  DEFAULT_RUN_CONFIG,
  type IncidentCheck,
  queueIncidentFixSchema,
  type RunResult,
  runConfigInputSchema,
  runConfigSchema,
  runnerClaimRequestSchema,
  runResultSchema,
  runTokenRequestSchema,
  sprintSlotKindSchema,
  updateSprintSchema,
  updateSprintSlotSchema,
} from "./sprints";

const OWNER_KINDS = [
  "implement",
  "review",
  "fix-review",
  "release",
  "custom",
] as const;

const slotInput = (kind: string) => ({
  at: "2026-12-25T09:00:00Z",
  kind,
  title: "Slot",
});

describe("the incident-fix slot kind", () => {
  test("is read back wherever a kind is stored or asked for", () => {
    expect(sprintSlotKindSchema.parse("incident-fix")).toBe("incident-fix");
    expect(
      runTokenRequestSchema.parse({ repo: "a/b", kind: "incident-fix" }).kind,
    ).toBe("incident-fix");
    expect(
      claimedRunSchema.parse({
        runId: "run",
        sprint: {
          id: "sprint",
          title: "Incident",
          goal: "",
          repo: "a/b",
          baseBranch: "main",
          branch: "incident-fix/x",
        },
        slot: { id: "slot", kind: "incident-fix", title: "Fix", task: "" },
        config: { ...DEFAULT_RUN_CONFIG, credential: "local" },
        context: "",
      }).slot.kind,
    ).toBe("incident-fix");
  });

  test("cannot be created or switched to by hand", () => {
    expect(
      createSprintSlotSchema.safeParse(slotInput("incident-fix")).success,
    ).toBe(false);
    expect(
      updateSprintSlotSchema.safeParse({ kind: "incident-fix" }).success,
    ).toBe(false);
  });

  test.each([...OWNER_KINDS])("leaves %s available by hand", (kind) => {
    expect(createSprintSlotSchema.parse(slotInput(kind)).kind).toBe(kind);
    expect(updateSprintSlotSchema.parse({ kind }).kind).toBe(kind);
  });
});

describe("the local credential", () => {
  test("is valid in a stored config", () => {
    expect(
      runConfigSchema.parse({ ...DEFAULT_RUN_CONFIG, credential: "local" })
        .credential,
    ).toBe("local");
  });

  test("is refused in every input config", () => {
    const config = { credential: "local" };
    expect(runConfigInputSchema.safeParse(config).success).toBe(false);
    expect(
      createSprintSchema.safeParse({
        title: "x",
        repo: "a/b",
        defaults: config,
      }).success,
    ).toBe(false);
    expect(updateSprintSchema.safeParse({ defaults: config }).success).toBe(
      false,
    );
    expect(
      createSprintSlotSchema.safeParse({ ...slotInput("implement"), config })
        .success,
    ).toBe(false);
    expect(updateSprintSlotSchema.safeParse({ config }).success).toBe(false);
  });

  test.each(["subscription", "gateway"] as const)(
    "leaves %s available as input",
    (credential) => {
      expect(runConfigInputSchema.parse({ credential }).credential).toBe(
        credential,
      );
      expect(
        createSprintSlotSchema.parse({
          ...slotInput("implement"),
          config: { credential },
        }).config.credential,
      ).toBe(credential);
    },
  );
});

type IncidentResult = Extract<RunResult, { kind: "incident-fix" }>;

const check = (exitCode: number, command = "bun test"): IncidentCheck => ({
  command,
  exitCode,
  output: `exit ${exitCode}`,
});

function result(overrides: Partial<IncidentResult> = {}): IncidentResult {
  return {
    kind: "incident-fix",
    summary: "Closed the pool on shutdown.",
    outcome: "fixed",
    failingCheck: "bun test",
    before: [check(1)],
    after: [check(0)],
    changedAreas: ["apps/api"],
    ...overrides,
  };
}

const accepts = (value: unknown) => runResultSchema.safeParse(value).success;

describe("an incident-fix result", () => {
  test("round trips, with and without notes", () => {
    const plain = result();
    const noted = result({ notes: "Flaky before the change too." });
    expect(runResultSchema.parse(plain)).toEqual(plain);
    expect(runResultSchema.parse(noted)).toEqual(noted);
  });

  test("fixed holds when one command among several went from failing to passing", () => {
    expect(
      accepts(
        result({
          before: [check(0, "bun lint"), check(137, "bun test")],
          after: [check(2, "bun lint"), check(0, "bun test")],
        }),
      ),
    ).toBe(true);
  });

  const unproven: [string, Partial<IncidentResult>][] = [
    ["no evidence at all", { before: [], after: [] }],
    ["nothing before", { before: [] }],
    ["nothing after", { after: [] }],
    ["a check that never failed", { before: [check(0)] }],
    ["a check that still fails", { after: [check(1)] }],
    [
      "a different command passing",
      { before: [check(1, "bun test")], after: [check(0, "bun lint")] },
    ],
    [
      "one command failing throughout and another passing throughout",
      {
        before: [check(1, "bun test"), check(0, "bun lint")],
        after: [check(1, "bun test"), check(0, "bun lint")],
      },
    ],
  ];
  test.each(unproven)("fixed is refused on %s", (_name, overrides) => {
    expect(accepts(result(overrides))).toBe(false);
  });

  test("a negative exit code counts as a failure", () => {
    expect(accepts(result({ before: [check(-1)] }))).toBe(true);
    expect(accepts(result({ after: [check(-1)] }))).toBe(false);
  });

  test.each(["could-not-reproduce", "no-fix"] as const)(
    "%s needs no evidence",
    (outcome) => {
      expect(accepts(result({ outcome, before: [], after: [] }))).toBe(true);
      expect(accepts(result({ outcome, after: [check(1)] }))).toBe(true);
    },
  );

  test("an unknown outcome is refused", () => {
    expect(accepts({ ...result(), outcome: "probably-fixed" })).toBe(false);
  });

  test("the failing check must be named, whatever the outcome", () => {
    for (const outcome of ["fixed", "could-not-reproduce", "no-fix"] as const) {
      expect(accepts(result({ outcome, failingCheck: "" }))).toBe(false);
      expect(accepts(result({ outcome, failingCheck: "  " }))).toBe(false);
    }
  });

  test.each([
    "summary",
    "outcome",
    "failingCheck",
    "before",
    "after",
    "changedAreas",
  ] as const)("is refused without %s", (field) => {
    const { [field]: _dropped, ...rest } = result();
    expect(accepts(rest)).toBe(false);
  });
});

describe("queueing an incident fix", () => {
  const input = {
    incidentId: "auto:1",
    title: "Storage is down",
    issueUrl: "https://github.com/denizlg24/denizlg24.com/issues/7",
    report: "It broke.",
  };
  const acceptsUrl = (issueUrl: string) =>
    queueIncidentFixSchema.safeParse({ ...input, issueUrl }).success;

  test("accepts an issue on GitHub", () => {
    expect(queueIncidentFixSchema.parse(input)).toEqual(input);
  });

  test.each([
    "http://github.com/a/b/issues/7",
    "https://gitlab.com/a/b/issues/7",
    "https://github.com.evil.example/a/b/issues/7",
    "https://evil.example/https://github.com/a/b/issues/7",
    "https://user@github.com/a/b/issues/7",
    "https://api.github.com/repos/a/b/issues/7",
    "https://www.github.com/a/b/issues/7",
    "https://github.com/a/b/pull/7",
    "https://github.com/a/b/issues",
    "https://github.com/a/b/issues/",
    "https://github.com/a/b/issues/0",
    "https://github.com/a/b/issues/seven",
    "https://github.com/a/b/issues/7/",
    "https://github.com/a/b/issues/7/events",
    "https://github.com/a/b/issues/7?x=1",
    "https://github.com/a/b/issues/7#issuecomment-1",
    "https://github.com/a/issues/7",
    "https://github.com/a/b/c/issues/7",
    "https://github.com/a/b/issues/7\nhttps://evil.example",
    " https://github.com/a/b/issues/7",
    "",
  ])("refuses %j as the issue", (issueUrl) => {
    expect(acceptsUrl(issueUrl)).toBe(false);
  });

  test.each(["incidentId", "title", "issueUrl", "report"] as const)(
    "requires %s",
    (field) => {
      const { [field]: _dropped, ...rest } = input;
      expect(queueIncidentFixSchema.safeParse(rest).success).toBe(false);
    },
  );
});

describe("a runner's claim", () => {
  const claim = { runnerId: "forge", capacity: 1, admissible: true };

  test("is still valid without credentials", () => {
    expect(runnerClaimRequestSchema.parse(claim)).toEqual(claim);
  });

  test("lists credential names", () => {
    const credentials = ["subscription", "gateway", "local"];
    expect(
      runnerClaimRequestSchema.parse({ ...claim, credentials }).credentials,
    ).toEqual(["subscription", "gateway", "local"]);
    expect(
      runnerClaimRequestSchema.parse({ ...claim, credentials: [] }).credentials,
    ).toEqual([]);
  });

  test("refuses anything that is not a credential name", () => {
    for (const credentials of [["llms_secret"], "local", [1]]) {
      expect(
        runnerClaimRequestSchema.safeParse({ ...claim, credentials }).success,
      ).toBe(false);
    }
  });
});
