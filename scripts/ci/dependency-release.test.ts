import { describe, expect, it } from "bun:test";
import {
  type Check,
  decideMerge,
  decideRun,
  followOutcome,
  isReviewStale,
  type MainRun,
  type MergeDecision,
  orderApprovals,
  type PullRequest,
  type ReleaseRun,
  type Review,
  type RunDecision,
  SPRINT_BRANCH_PREFIX,
  STALE_REVIEW,
} from "./dependency-release";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const green: Check[] = [
  { name: "Select relevant checks", state: "pass" },
  { name: "Typecheck", state: "pass" },
];

const sprintPull = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  author: "app/denizlg24-forge",
  headRef: "deps/auto-2026-12-27",
  title: "Update dependencies",
  draft: false,
  mergeable: "MERGEABLE",
  files: ["package.json", "bun.lock", "apps/web/package.json"],
  checks: green,
  reviewDecision: "",
  reviewStale: false,
  ...overrides,
});

const actionsPull = (overrides: Partial<PullRequest> = {}): PullRequest => ({
  author: "app/dependabot",
  headRef: "dependabot/github_actions/actions/cache-6.1.0",
  title: "Bump actions/cache from 6.0.1 to 6.1.0",
  draft: false,
  mergeable: "MERGEABLE",
  files: [".github/workflows/ci.yml"],
  checks: green,
  reviewDecision: "",
  reviewStale: false,
  ...overrides,
});

const releaseRun = (overrides: Partial<ReleaseRun> = {}): ReleaseRun => ({
  name: "Deploy API",
  status: "completed",
  conclusion: "success",
  attempt: 1,
  pendingEnvironments: [],
  ...overrides,
});

const expectBlocked = (
  decision: MergeDecision,
  action: "ignore" | "wait" | "hold",
): string => {
  expect(decision.action).toBe(action);
  const reason = decision.action === "merge" ? "" : decision.reason;
  expect(reason.trim()).not.toBe("");
  return reason;
};

const expectFailedRun = (decision: RunDecision): string => {
  expect(decision.action).toBe("failed");
  const reason = decision.action === "failed" ? decision.reason : "";
  expect(reason.trim()).not.toBe("");
  return reason;
};

describe("SPRINT_BRANCH_PREFIX", () => {
  it("is the automatic dependency branch prefix", () => {
    expect(SPRINT_BRANCH_PREFIX).toBe("deps/auto-");
  });
});

describe("decideMerge eligibility", () => {
  it("merges a green sprint dependency pull request", () => {
    expect(decideMerge(sprintPull(), [])).toEqual({ action: "merge" });
  });

  it("merges a green minor GitHub Actions update from Dependabot", () => {
    expect(decideMerge(actionsPull(), [])).toEqual({ action: "merge" });
  });

  const ineligible: [string, PullRequest][] = [
    ["a person on a sprint branch", sprintPull({ author: "denizlg24" })],
    [
      "the forge name without its app prefix",
      sprintPull({ author: "denizlg24-forge" }),
    ],
    ["Dependabot on a sprint branch", sprintPull({ author: "app/dependabot" })],
    [
      "the forge app on another branch",
      sprintPull({ headRef: "feature/something" }),
    ],
    [
      "the forge app with the prefix in the middle of the branch",
      sprintPull({ headRef: "fix/deps/auto-2026-12-27" }),
    ],
    ["a person on a Dependabot branch", actionsPull({ author: "denizlg24" })],
    [
      "the forge app on a Dependabot branch",
      actionsPull({ author: "app/denizlg24-forge" }),
    ],
    [
      "Dependabot updating another ecosystem",
      actionsPull({ headRef: "dependabot/npm_and_yarn/next-16.3.1" }),
    ],
  ];

  it.each(ineligible)("ignores %s", (_label, pull) => {
    expectBlocked(decideMerge(pull, []), "ignore");
  });

  it("ignores an ineligible pull request whatever its condition", () => {
    const pull = sprintPull({
      author: "denizlg24",
      draft: true,
      mergeable: "CONFLICTING",
      files: ["infra/compose.yml"],
      checks: [{ name: "Typecheck", state: "fail" }],
    });
    expectBlocked(
      decideMerge(pull, [{ name: "Deploy API", status: "waiting" }]),
      "ignore",
    );
  });

  it("waits on a draft of either kind", () => {
    expectBlocked(decideMerge(sprintPull({ draft: true }), []), "wait");
    expectBlocked(decideMerge(actionsPull({ draft: true }), []), "wait");
  });
});

describe("decideMerge files in a sprint pull request", () => {
  it.each([
    ".github/workflows/ci.yml",
    ".github/dependabot.yml",
    "infra/llm/compose.yml",
    "drizzle/0001_init.sql",
    "migrations/0001_init.sql",
    "packages/cloud-core/drizzle/0072_add.sql",
    "packages/cloud-core/drizzle/meta/_journal.json",
    "apps/envoy/prisma/migrations/2026/migration.sql",
  ])("holds for %s and names it", (path) => {
    const files = ["package.json", path, "bun.lock"];
    const reason = expectBlocked(
      decideMerge(sprintPull({ files }), []),
      "hold",
    );
    expect(reason).toContain(path);
  });

  it.each([
    "apps/macros/drizzle.config.ts",
    "packages/cloud-core/src/migrations.ts",
    "scripts/migrations",
    "packages/drizzle-helpers/index.ts",
    "apps/web/lib/old-migrations/index.ts",
    "infrastructure.md",
    ".gitignore",
  ])("merges with %s, which is not in a protected directory", (path) => {
    expect(decideMerge(sprintPull({ files: [path] }), [])).toEqual({
      action: "merge",
    });
  });

  it("does not apply the major version rule to a sprint pull request", () => {
    expect(
      decideMerge(sprintPull({ title: "Bump next from 16.3.0 to 17.0.0" }), []),
    ).toEqual({ action: "merge" });
  });
});

describe("decideMerge GitHub Actions updates", () => {
  it.each([
    "package.json",
    ".github/dependabot.yml",
    ".github/actions/setup/action.yml",
    "apps/web/.github/workflows/ci.yml",
  ])("holds when %s changes beside a workflow", (path) => {
    const files = [".github/workflows/ci.yml", path];
    expectBlocked(decideMerge(actionsPull({ files }), []), "hold");
  });

  it.each([
    "Bump actions/cache from 6.0.1 to 6.1.0",
    "Bump actions/cache from v6.0.1 to v6.0.2",
    "Bump actions/cache from 10.1.0 to 10.2.0",
    "Bump actions/cache from 6.0.1 to 6.1.0 in the actions group",
  ])("merges %s", (title) => {
    expect(decideMerge(actionsPull({ title }), [])).toEqual({
      action: "merge",
    });
  });

  it.each([
    "Bump actions/cache from 5 to 6",
    "Bump actions/cache from 5.4.3 to 6.0.0",
    "Bump actions/cache from v5.4.3 to v6.0.0",
    "Bump actions/cache from 1.9.0 to 10.0.0",
    "Bump actions/cache from 9.9.9 to 10.0.0",
  ])("holds the major update %s", (title) => {
    expectBlocked(decideMerge(actionsPull({ title }), []), "hold");
  });

  it.each([
    "Bump the actions group with 3 updates",
    "Bump actions/cache",
    "",
    "Bump actions/cache from `8f4b7f8` to `11bd719`",
    "Bump actions/cache from 8f4b7f8 to 8e8c483",
    "Bump actions/cache from 8f4b7f84864484a7bf31766abe9204da3cbe65b3 to 8e8c483db84b4bee98b60c0593521ed34d9990e8",
    "Bump actions/cache from abcdef1 to fedcba2",
  ])("holds when the size cannot be told from '%s'", (title) => {
    expectBlocked(decideMerge(actionsPull({ title }), []), "hold");
  });
});

describe("decideMerge checks", () => {
  it.each(["fail", "cancel"] as const)(
    "holds on a %s check and names it",
    (state) => {
      const reason = expectBlocked(
        decideMerge(
          sprintPull({ checks: [...green, { name: "Build web", state }] }),
          [],
        ),
        "hold",
      );
      expect(reason).toContain("Build web");
    },
  );

  it.each(["fail", "cancel"] as const)(
    "waits on a %s check while another is pending, then holds once it finishes",
    (state) => {
      const broken: Check = { name: "Build web", state };
      const pending: Check = { name: "Build api", state: "pending" };
      const finished: Check = { name: "Build api", state: "pass" };
      for (const order of [
        (other: Check) => [...green, broken, other],
        (other: Check) => [...green, other, broken],
        (other: Check) => [other, broken, ...green],
      ]) {
        expectBlocked(
          decideMerge(sprintPull({ checks: order(pending) }), []),
          "wait",
        );
        const reason = expectBlocked(
          decideMerge(sprintPull({ checks: order(finished) }), []),
          "hold",
        );
        expect(reason).toContain("Build web");
      }
    },
  );

  it("waits when failed and cancelled checks sit beside a single pending one", () => {
    const checks: Check[] = [
      ...green,
      { name: "Build web", state: "fail" },
      { name: "Build cloud", state: "cancel" },
      { name: "Build api", state: "pending" },
    ];
    expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
  });

  describe("when the selecting check itself breaks", () => {
    const name = "Select relevant checks";

    it.each(["fail", "cancel"] as const)(
      "holds on its %s and names it once nothing is pending",
      (state) => {
        const first: Check = { name, state };
        for (const checks of [
          [first],
          [first, { name: "Typecheck", state: "skipping" } satisfies Check],
        ]) {
          const reason = expectBlocked(
            decideMerge(sprintPull({ checks }), []),
            "hold",
          );
          expect(reason).toContain(name);
        }
      },
    );

    it.each(["fail", "cancel"] as const)(
      "waits on its %s while another check is pending",
      (state) => {
        const checks: Check[] = [
          { name, state },
          { name: "Typecheck", state: "pending" },
        ];
        expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
      },
    );
  });

  it("merges past skipped checks", () => {
    const checks: Check[] = [
      ...green,
      { name: "Build ios", state: "skipping" },
    ];
    expect(decideMerge(sprintPull({ checks }), [])).toEqual({
      action: "merge",
    });
  });

  it("waits for a pending check", () => {
    const checks: Check[] = [...green, { name: "Build web", state: "pending" }];
    expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
  });

  it("waits when no check has been reported", () => {
    expectBlocked(decideMerge(sprintPull({ checks: [] }), []), "wait");
  });

  it("waits when the selecting check is missing", () => {
    const checks: Check[] = [{ name: "Typecheck", state: "pass" }];
    expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
  });

  it.each(["fail", "cancel"] as const)(
    "waits when the selecting check is missing beside a %s check",
    (state) => {
      const checks: Check[] = [{ name: "Select workspaces", state }];
      expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
    },
  );

  it("waits when the selecting check was skipped rather than passed", () => {
    const checks: Check[] = [
      { name: "Select relevant checks", state: "skipping" },
      { name: "Typecheck", state: "pass" },
    ];
    expectBlocked(decideMerge(sprintPull({ checks }), []), "wait");
  });
});

describe("decideMerge mergeability", () => {
  it("holds a conflicting pull request", () => {
    expectBlocked(
      decideMerge(sprintPull({ mergeable: "CONFLICTING" }), []),
      "hold",
    );
  });

  it("waits while mergeability is unknown", () => {
    expectBlocked(
      decideMerge(sprintPull({ mergeable: "UNKNOWN" }), []),
      "wait",
    );
  });
});

describe.each([
  { kind: "sprint", pullOf: sprintPull },
  { kind: "GitHub Actions", pullOf: actionsPull },
])("decideMerge review of a $kind pull request", ({ pullOf }) => {
  const rejected = (overrides: Partial<PullRequest> = {}) =>
    pullOf({ reviewDecision: "CHANGES_REQUESTED", ...overrides });

  it("holds when changes are requested and mentions the review", () => {
    const reason = expectBlocked(decideMerge(rejected(), []), "hold");
    expect(reason).toMatch(/review/i);
  });

  it.each(["", "APPROVED", "REVIEW_REQUIRED"] as const)(
    "merges when the review decision is '%s'",
    (reviewDecision) => {
      expect(decideMerge(pullOf({ reviewDecision }), [])).toEqual({
        action: "merge",
      });
    },
  );

  it("waits for a new review when the changes were requested on an older commit", () => {
    expect(decideMerge(rejected({ reviewStale: true }), [])).toEqual({
      action: "wait",
      reason: STALE_REVIEW,
    });
  });

  it.each(["", "APPROVED", "REVIEW_REQUIRED"] as const)(
    "disregards staleness when the review decision is '%s'",
    (reviewDecision) => {
      expect(
        decideMerge(pullOf({ reviewDecision, reviewStale: true }), []),
      ).toEqual({ action: "merge" });
    },
  );

  it.each([true, false])(
    "holds for a broken check rather than the review when its staleness is %p",
    (reviewStale) => {
      for (const state of ["fail", "cancel"] as const) {
        const checks: Check[] = [...green, { name: "Build web", state }];
        const decision = decideMerge(rejected({ checks, reviewStale }), []);
        expect(expectBlocked(decision, "hold")).toContain("Build web");
        expect(decision).toEqual(decideMerge(pullOf({ checks }), []));
      }
    },
  );

  it.each([true, false])(
    "holds for a conflict rather than the review when its staleness is %p",
    (reviewStale) => {
      const mergeable = "CONFLICTING";
      const decision = decideMerge(rejected({ mergeable, reviewStale }), []);
      expectBlocked(decision, "hold");
      expect(decision).toEqual(decideMerge(pullOf({ mergeable }), []));
    },
  );

  it("ignores a stale review on a pull request that is not a dependency release", () => {
    expectBlocked(
      decideMerge(rejected({ author: "denizlg24", reviewStale: true }), []),
      "ignore",
    );
  });

  it("waits for a pending check before holding for requested changes", () => {
    const checks: Check[] = [...green, { name: "Build web", state: "pending" }];
    expectBlocked(decideMerge(rejected({ checks }), []), "wait");
  });

  it("waits on a draft with changes requested", () => {
    expectBlocked(decideMerge(rejected({ draft: true }), []), "wait");
  });

  it("ignores requested changes on a pull request that is not a dependency release", () => {
    expectBlocked(decideMerge(rejected({ author: "denizlg24" }), []), "ignore");
  });

  it("holds for requested changes while a workflow runs on main", () => {
    const reason = expectBlocked(
      decideMerge(rejected(), [{ name: "Deploy API", status: "in_progress" }]),
      "hold",
    );
    expect(reason).toMatch(/review/i);
  });
});

describe("isReviewStale", () => {
  const HEAD = "head-commit";
  const OLD = "old-commit";
  const OLDER = "older-commit";

  const review = (reviewer: string, state: string, commit: string): Review => ({
    reviewer,
    state,
    commit,
  });

  const requested = (reviewer: string, commit: string) =>
    review(reviewer, "CHANGES_REQUESTED", commit);

  it("is false without reviews", () => {
    expect(isReviewStale([], HEAD)).toBe(false);
  });

  it.each(["APPROVED", "DISMISSED", "COMMENTED", "PENDING"])(
    "is false when the only review is %s, on any commit",
    (state) => {
      expect(isReviewStale([review("a", state, OLD)], HEAD)).toBe(false);
      expect(isReviewStale([review("a", state, HEAD)], HEAD)).toBe(false);
    },
  );

  it("is true when changes were requested on an older commit", () => {
    expect(isReviewStale([requested("a", OLD)], HEAD)).toBe(true);
  });

  it("is false when changes were requested on the head", () => {
    expect(isReviewStale([requested("a", HEAD)], HEAD)).toBe(false);
  });

  it("is true when every blocker is on some other commit", () => {
    expect(
      isReviewStale([requested("a", OLDER), requested("b", OLD)], HEAD),
    ).toBe(true);
  });

  it("is false when one of several blockers is on the head, in either order", () => {
    const old = requested("a", OLD);
    const current = requested("b", HEAD);
    expect(isReviewStale([old, current], HEAD)).toBe(false);
    expect(isReviewStale([current, old], HEAD)).toBe(false);
  });

  it.each(["APPROVED", "DISMISSED"])(
    "stops counting a reviewer whose request on the head became %s",
    (state) => {
      const withdrawn = [requested("b", HEAD), review("b", state, HEAD)];
      expect(isReviewStale([requested("a", OLD), ...withdrawn], HEAD)).toBe(
        true,
      );
      expect(isReviewStale(withdrawn, HEAD)).toBe(false);
    },
  );

  it.each(["APPROVED", "DISMISSED"])(
    "is false when the only request, on an older commit, became %s",
    (state) => {
      for (const commit of [OLD, HEAD]) {
        expect(
          isReviewStale(
            [requested("a", OLD), review("a", state, commit)],
            HEAD,
          ),
        ).toBe(false);
      }
    },
  );

  it("does not let one reviewer's approval clear another's request", () => {
    expect(
      isReviewStale([requested("a", OLD), review("b", "APPROVED", HEAD)], HEAD),
    ).toBe(true);
    expect(
      isReviewStale(
        [requested("a", HEAD), review("b", "APPROVED", HEAD)],
        HEAD,
      ),
    ).toBe(false);
  });

  it("is false when a reviewer requests changes again on the head", () => {
    expect(
      isReviewStale([requested("a", OLD), requested("a", HEAD)], HEAD),
    ).toBe(false);
  });

  it.each(["APPROVED", "DISMISSED"])(
    "counts a request made after an earlier %s verdict",
    (state) => {
      const earlier = review("a", state, OLDER);
      expect(isReviewStale([earlier, requested("a", OLD)], HEAD)).toBe(true);
      expect(isReviewStale([earlier, requested("a", HEAD)], HEAD)).toBe(false);
    },
  );

  it.each(["COMMENTED", "PENDING"])(
    "keeps a reviewer's verdict through a later %s review",
    (state) => {
      const later = review("a", state, HEAD);
      expect(isReviewStale([requested("a", HEAD), later], HEAD)).toBe(false);
      expect(isReviewStale([requested("a", OLD), later], HEAD)).toBe(true);
      expect(
        isReviewStale(
          [requested("a", OLD), review("a", "APPROVED", OLD), later],
          HEAD,
        ),
      ).toBe(false);
    },
  );

  it("follows interleaved reviewers until the last blocker on the head approves", () => {
    const history = [
      requested("a", OLDER),
      requested("b", OLD),
      review("a", "COMMENTED", OLD),
      requested("c", HEAD),
      review("b", "APPROVED", HEAD),
      review("c", "COMMENTED", HEAD),
    ];
    expect(isReviewStale(history, HEAD)).toBe(false);
    const approved = [...history, review("c", "APPROVED", HEAD)];
    expect(isReviewStale(approved, HEAD)).toBe(true);
    expect(
      isReviewStale([...approved, review("a", "APPROVED", HEAD)], HEAD),
    ).toBe(false);
  });
});

describe("decideMerge runs on main", () => {
  const awaiting: MainRun = { name: "Terraform", status: "waiting" };
  const running: MainRun = { name: "Deploy API", status: "in_progress" };
  const finished: MainRun = { name: "CI", status: "completed" };

  it("merges when every run on main is completed", () => {
    expect(decideMerge(sprintPull(), [finished, finished])).toEqual({
      action: "merge",
    });
  });

  it("holds while a release on main awaits approval", () => {
    expectBlocked(decideMerge(sprintPull(), [finished, awaiting]), "hold");
  });

  it.each(["queued", "in_progress", "pending", "requested"])(
    "waits while a run on main is %s",
    (status) => {
      expectBlocked(
        decideMerge(sprintPull(), [finished, { name: "Deploy API", status }]),
        "wait",
      );
    },
  );

  it("holds rather than waits when both exist, in either order", () => {
    expectBlocked(decideMerge(sprintPull(), [awaiting, running]), "hold");
    expectBlocked(decideMerge(sprintPull(), [running, awaiting]), "hold");
  });

  it("applies to GitHub Actions updates too", () => {
    expectBlocked(decideMerge(actionsPull(), [awaiting]), "hold");
    expectBlocked(decideMerge(actionsPull(), [running]), "wait");
  });
});

describe("decideRun waiting for approval", () => {
  const waiting = (pendingEnvironments: string[], attempt = 1) =>
    decideRun(
      releaseRun({
        status: "waiting",
        conclusion: null,
        attempt,
        pendingEnvironments,
      }),
    );

  it.each([
    [["forge"]],
    [["terraform-production"]],
    [["forge", "terraform-production"]],
  ])("approves %j", (environments) => {
    expect(waiting(environments)).toEqual({ action: "approve" });
  });

  it("approves on a later attempt as well", () => {
    expect(waiting(["forge"], 3)).toEqual({ action: "approve" });
  });

  it("fails on another environment and names it", () => {
    expect(expectFailedRun(waiting(["jarvis-release"]))).toContain(
      "jarvis-release",
    );
  });

  it("fails when another environment is pending beside an approvable one", () => {
    expect(expectFailedRun(waiting(["forge", "npm-release"]))).toContain(
      "npm-release",
    );
    expect(expectFailedRun(waiting(["npm-release", "forge"]))).toContain(
      "npm-release",
    );
  });

  it("does not approve an environment that only resembles an approvable one", () => {
    expect(expectFailedRun(waiting(["forge-preview"]))).toContain(
      "forge-preview",
    );
  });

  it("waits when no pending environment is listed", () => {
    expect(waiting([])).toEqual({ action: "wait" });
  });
});

describe("decideRun in other states", () => {
  it.each(["queued", "in_progress", "pending", "requested"])(
    "waits while the run is %s",
    (status) => {
      expect(decideRun(releaseRun({ status, conclusion: null }))).toEqual({
        action: "wait",
      });
    },
  );

  it.each(["success", "skipped", "neutral"])(
    "is done when completed with %s",
    (conclusion) => {
      expect(decideRun(releaseRun({ conclusion }))).toEqual({ action: "done" });
    },
  );

  it("is done when the third attempt succeeds", () => {
    expect(decideRun(releaseRun({ attempt: 3 }))).toEqual({ action: "done" });
  });

  const unsuccessful = ["failure", "cancelled", "timed_out", null];

  it.each(unsuccessful)(
    "reruns the failed jobs after conclusion %p on attempts 1 and 2",
    (conclusion) => {
      for (const attempt of [1, 2]) {
        expect(decideRun(releaseRun({ conclusion, attempt }))).toEqual({
          action: "rerun",
          scope: "failed",
        });
      }
    },
  );

  it("reruns all of Terraform on attempts 1 and 2", () => {
    for (const attempt of [1, 2]) {
      expect(
        decideRun(
          releaseRun({ name: "Terraform", conclusion: "failure", attempt }),
        ),
      ).toEqual({ action: "rerun", scope: "all" });
    }
  });

  it("reruns only the failed jobs of a run whose name merely includes Terraform", () => {
    expect(
      decideRun(releaseRun({ name: "Terraform drift", conclusion: "failure" })),
    ).toEqual({ action: "rerun", scope: "failed" });
  });

  it.each(unsuccessful)(
    "fails naming the run after conclusion %p on attempt 3 or later",
    (conclusion) => {
      for (const name of ["Deploy API", "Terraform"]) {
        for (const attempt of [3, 4]) {
          const decision = decideRun(releaseRun({ name, conclusion, attempt }));
          expect(expectFailedRun(decision)).toContain(name);
        }
      }
    },
  );
});

describe("followOutcome", () => {
  const done: RunDecision = { action: "done" };
  const failedApi: RunDecision = { action: "failed", reason: "API broke" };
  const failedWeb: RunDecision = { action: "failed", reason: "Web broke" };
  const open: RunDecision[] = [
    { action: "wait" },
    { action: "approve" },
    { action: "rerun", scope: "failed" },
    { action: "rerun", scope: "all" },
  ];

  const expectFailure = (
    decisions: RunDecision[],
    elapsedMs: number,
  ): string[] => {
    const outcome = followOutcome(decisions, elapsedMs);
    expect(outcome.state).toBe("failed");
    return outcome.state === "failed" ? outcome.reasons : [];
  };

  it("keeps following for the first 3 minutes whatever has settled", () => {
    for (const elapsed of [0, 3 * MINUTE - 1]) {
      for (const decisions of [[done], [failedApi], [done, failedApi], []]) {
        expect(followOutcome(decisions, elapsed)).toEqual({
          state: "following",
        });
      }
    }
  });

  it("verifies once everything is done after 3 minutes", () => {
    expect(followOutcome([done, done], 3 * MINUTE + 1)).toEqual({
      state: "verify",
    });
  });

  it.each(open)("keeps following while a run is at %j", (decision) => {
    for (const elapsed of [3 * MINUTE + 1, 6 * HOUR - 1]) {
      expect(followOutcome([done, decision], elapsed)).toEqual({
        state: "following",
      });
    }
  });

  it.each(open)(
    "keeps following past a failure while a run is at %j",
    (decision) => {
      expect(followOutcome([failedApi, decision], HOUR)).toEqual({
        state: "following",
      });
      expect(followOutcome([decision, failedApi], HOUR)).toEqual({
        state: "following",
      });
    },
  );

  it("keeps following while there are no runs within 6 hours", () => {
    for (const elapsed of [3 * MINUTE + 1, 6 * HOUR - 1]) {
      expect(followOutcome([], elapsed)).toEqual({ state: "following" });
    }
  });

  it("fails with every failure's reason when nothing is open", () => {
    const reasons = expectFailure([failedApi, done, failedWeb], HOUR);
    expect(reasons.toSorted()).toEqual(["API broke", "Web broke"]);
  });

  it.each(open)("keeps following at exactly 6 hours at %j", (decision) => {
    for (const decisions of [[decision], [done, decision, failedApi]]) {
      expect(followOutcome(decisions, 6 * HOUR)).toEqual({
        state: "following",
      });
    }
  });

  it("keeps following at exactly 6 hours when there are no runs", () => {
    expect(followOutcome([], 6 * HOUR)).toEqual({ state: "following" });
  });

  it.each(open)("is overdue past 6 hours while a run is at %j", (decision) => {
    for (const elapsed of [6 * HOUR + 1, 72 * HOUR]) {
      for (const decisions of [
        [decision],
        [done, decision],
        [decision, done],
      ]) {
        expect(followOutcome(decisions, elapsed)).toStrictEqual({
          state: "overdue",
        });
      }
    }
  });

  it.each(open)(
    "is overdue past 6 hours despite failures while a run is at %j",
    (decision) => {
      for (const decisions of [
        [failedApi, decision, failedWeb],
        [decision, failedApi],
        [failedApi, done, decision],
      ]) {
        expect(followOutcome(decisions, 6 * HOUR + 1)).toStrictEqual({
          state: "overdue",
        });
      }
    },
  );

  it("says no release started past 6 hours without runs", () => {
    const reasons = expectFailure([], 6 * HOUR + 1);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatch(/\b(no|never)\b.*\bstart/i);
  });

  it("fails past 6 hours when no run ever appeared", () => {
    const reasons = expectFailure([], 6 * HOUR + 1);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]?.trim()).toBeTruthy();
  });

  it("verifies past 6 hours when everything is done", () => {
    expect(followOutcome([done, done], 6 * HOUR + 1)).toEqual({
      state: "verify",
    });
  });

  it("reports only the failures past 6 hours when nothing is open", () => {
    expect(expectFailure([done, failedApi], 6 * HOUR + 1)).toEqual([
      "API broke",
    ]);
  });

  it("reports every failure past 6 hours when nothing is open", () => {
    const reasons = expectFailure([failedApi, done, failedWeb], 6 * HOUR + 1);
    expect(reasons.toSorted()).toEqual(["API broke", "Web broke"]);
  });
});

describe("a release followed from merge to settlement", () => {
  const settle = (runs: ReleaseRun[], elapsedMs: number) =>
    followOutcome(runs.map(decideRun), elapsedMs);

  it("follows through approval and a rerun, then verifies", () => {
    const ci = releaseRun({ name: "CI" });
    const terraform = releaseRun({ name: "Terraform" });

    expect(
      settle(
        [
          ci,
          {
            ...terraform,
            status: "waiting",
            conclusion: null,
            pendingEnvironments: ["terraform-production"],
          },
        ],
        5 * MINUTE,
      ),
    ).toEqual({ state: "following" });
    expect(
      settle([ci, { ...terraform, conclusion: "failure" }], 10 * MINUTE),
    ).toEqual({ state: "following" });
    expect(settle([ci, { ...terraform, attempt: 2 }], 20 * MINUTE)).toEqual({
      state: "verify",
    });
  });

  it("goes overdue on a forgotten approval, then verifies once it settles", () => {
    const ci = releaseRun({ name: "CI" });
    const api = releaseRun({ name: "Deploy API" });
    const awaitingApproval = releaseRun({
      name: "Deploy API",
      status: "waiting",
      conclusion: null,
      pendingEnvironments: ["forge"],
    });

    expect(settle([ci, awaitingApproval], 6 * HOUR)).toEqual({
      state: "following",
    });
    expect(settle([ci, awaitingApproval], 9 * HOUR)).toStrictEqual({
      state: "overdue",
    });
    expect(settle([ci, api], 10 * HOUR)).toEqual({ state: "verify" });
  });

  it("fails naming the run that exhausted its attempts", () => {
    const outcome = settle(
      [
        releaseRun({ name: "CI" }),
        releaseRun({ name: "Deploy API", conclusion: "failure", attempt: 3 }),
      ],
      30 * MINUTE,
    );
    expect(outcome).toEqual({
      state: "failed",
      reasons: [expect.stringContaining("Deploy API")],
    });
  });
});

describe("orderApprovals", () => {
  const approve: RunDecision = { action: "approve" };
  const done: RunDecision = { action: "done" };
  const failed: RunDecision = { action: "failed", reason: "API broke" };
  const settled: RunDecision[] = [done, failed];
  const unsettled: RunDecision[] = [
    { action: "wait" },
    approve,
    { action: "rerun", scope: "all" },
    { action: "rerun", scope: "failed" },
  ];
  const notApprovable: RunDecision[] = [
    ...settled,
    ...unsettled.filter((decision) => decision !== approve),
  ];

  const entry = (name: string, decision: RunDecision, id = 1) => ({
    run: { name, id },
    decision,
  });

  const expectApproved = (
    runs: ReturnType<typeof entry>[],
    expected: ReturnType<typeof entry>[],
    otherHostsBusy = false,
  ) => {
    const approved = orderApprovals(runs, otherHostsBusy);
    expect(approved).toHaveLength(expected.length);
    expected.forEach(({ run }, index) => {
      expect(approved[index]).toBe(run);
    });
  };

  it("approves nothing when there are no runs", () => {
    expect(orderApprovals([], false)).toEqual([]);
    expect(orderApprovals([], true)).toEqual([]);
  });

  it("approves Terraform when it is the only run", () => {
    const terraform = entry("Terraform", approve);
    expectApproved([terraform], [terraform]);
  });

  it.each(notApprovable)("never approves a run at %j", (decision) => {
    expectApproved([entry("Deploy API", decision)], []);
    expectApproved([entry("Terraform", decision)], []);
  });

  it.each(settled)("approves Terraform beside a run at %j", (decision) => {
    const terraform = entry("Terraform", approve);
    const other = entry("Deploy API", decision);
    expectApproved([terraform, other], [terraform]);
    expectApproved([other, terraform], [terraform]);
  });

  it("approves Terraform once the others are a mix of done and failed", () => {
    const terraform = entry("Terraform", approve);
    expectApproved(
      [entry("CI", done), terraform, entry("Deploy API", failed)],
      [terraform],
    );
  });

  it.each(unsettled)(
    "leaves Terraform out while one other run is at %j",
    (decision) => {
      const terraform = entry("Terraform", approve);
      const ci = entry("CI", done);
      const other = entry("Deploy API", decision);
      const expected = decision === approve ? [other] : [];
      expectApproved([terraform, ci, other], expected);
      expectApproved([other, ci, terraform], expected);
    },
  );

  it("approves the others in input order while Terraform is left out", () => {
    const web = entry("Deploy web", approve);
    const api = entry("Deploy API", approve);
    const waiting = entry("CI", { action: "wait" });
    const terraform = entry("Terraform", approve);
    expectApproved([web, terraform, waiting, api], [web, api]);
    expectApproved([api, waiting, terraform, web], [api, web]);
  });

  it.each(notApprovable)(
    "approves the others while Terraform itself is at %j",
    (decision) => {
      const api = entry("Deploy API", approve);
      expectApproved([entry("Terraform", decision), api], [api]);
    },
  );

  it.each(["Terraform drift", "terraform", "Plan Terraform"])(
    "treats %s as an ordinary run",
    (name) => {
      const similar = entry(name, approve);
      const terraform = entry("Terraform", approve);
      expectApproved([similar, entry("CI", { action: "wait" })], [similar]);
      expectApproved([terraform, similar], [similar]);
    },
  );

  describe("while a host release of another merge is running", () => {
    const terraform = entry("Terraform", approve);

    it("leaves Terraform out when it is the only run", () => {
      expectApproved([terraform], [], true);
    });

    it.each(settled)(
      "leaves Terraform out even when every other run is at %j",
      (decision) => {
        const others = [entry("CI", decision), entry("Deploy API", decision)];
        expectApproved([terraform, ...others], [], true);
        expectApproved([...others, terraform], [], true);
      },
    );

    it("approves the other runs in input order", () => {
      const web = entry("Deploy web", approve);
      const api = entry("Deploy API", approve);
      const ci = entry("CI", { action: "wait" });
      expectApproved([web, terraform, ci, api], [web, api], true);
      expectApproved([api, web], [api, web], true);
    });

    it.each(notApprovable)("never approves a run at %j", (decision) => {
      expectApproved([entry("Deploy API", decision)], [], true);
      expectApproved([entry("Terraform", decision)], [], true);
    });

    it.each(["Terraform drift", "terraform", "Plan Terraform"])(
      "still approves %s, which is an ordinary run",
      (name) => {
        const similar = entry(name, approve);
        expectApproved([terraform, similar], [similar], true);
      },
    );

    it("approves Terraform once that release has finished", () => {
      const runs = [entry("Deploy API", done), terraform];
      expectApproved(runs, [], true);
      expectApproved(runs, [terraform], false);
    });
  });

  it("approves separate runs that share a name", () => {
    const first = entry("Deploy API", approve, 1);
    const second = entry("Deploy API", approve, 2);
    expectApproved([second, first], [second, first]);
  });

  it("approves Terraform last as a release settles", () => {
    const names = ["Terraform", "Deploy API", "CI"];
    const at = (...decisions: [RunDecision, RunDecision, RunDecision]) =>
      orderApprovals(
        decisions.map((decision, index) => ({
          run: { name: names[index] ?? "" },
          decision,
        })),
        false,
      ).map((run) => run.name);

    expect(at(approve, approve, { action: "wait" })).toEqual(["Deploy API"]);
    expect(at(approve, { action: "wait" }, done)).toEqual([]);
    expect(at(approve, { action: "rerun", scope: "failed" }, done)).toEqual([]);
    expect(at(approve, done, done)).toEqual(["Terraform"]);
    expect(at(done, done, done)).toEqual([]);
  });
});
