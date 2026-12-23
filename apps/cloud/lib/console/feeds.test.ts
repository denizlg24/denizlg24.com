import { describe, expect, test } from "bun:test";
import {
  DEPLOYMENT_STATUSES,
  type DeploymentStatus,
} from "@repo/schemas/cloud";
import {
  type DeploymentFeedItem,
  OPERATION_STATUSES,
} from "@repo/schemas/platform";

import {
  branchOf,
  deploymentDuration,
  deploymentTone,
  isOpenDeployment,
  isOpenOperation,
  operationDuration,
  shortSha,
  splitOperations,
} from "./feeds";
import {
  deploymentOutcome,
  iso,
  MINUTE,
  NOW,
  operation,
  SECOND,
} from "./test-fixtures";

const OPEN: DeploymentStatus[] = ["queued", "building", "deploying"];

function deployment(
  input: Partial<
    Pick<
      DeploymentFeedItem,
      "status" | "startedAt" | "readyAt" | "buildDurationMs"
    >
  > = {},
): DeploymentFeedItem {
  return {
    id: "00000000-0000-4000-b000-000000000001",
    siteId: "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/shortn-web",
    site: "shortn-web",
    group: "shortn-prod",
    kind: "production",
    status: input.status ?? "ready",
    ...deploymentOutcome(input.status ?? "ready"),
    gitRef: "refs/heads/main",
    gitSha: "0123456789abcdef0123456789abcdef01234567",
    gitMessage: null,
    hostname: "shortn-web.example.com",
    createdAt: iso(NOW - 10 * MINUTE),
    startedAt: input.startedAt === undefined ? null : input.startedAt,
    readyAt: input.readyAt === undefined ? null : input.readyAt,
    buildDurationMs:
      input.buildDurationMs === undefined ? null : input.buildDurationMs,
    screenshot: false,
  };
}

describe("isOpenDeployment", () => {
  test.each([...DEPLOYMENT_STATUSES])("%s", (status) => {
    expect(isOpenDeployment(status)).toBe(OPEN.includes(status));
  });
});

describe("deploymentTone", () => {
  test("ready is good", () => {
    expect(deploymentTone("ready")).toBe("good");
  });

  test("failed is critical", () => {
    expect(deploymentTone("failed")).toBe("critical");
  });

  test.each(OPEN)("%s is busy", (status) => {
    expect(deploymentTone(status)).toBe("busy");
  });

  test.each(["cancelled", "superseded", "interrupted"] as const)(
    "%s is muted",
    (status) => {
      expect(deploymentTone(status)).toBe("muted");
    },
  );
});

describe("branchOf", () => {
  test("strips refs/heads/", () => {
    expect(branchOf("refs/heads/main")).toBe("main");
    expect(branchOf("refs/heads/feature/login")).toBe("feature/login");
  });

  test("a pull request head ref is #N", () => {
    expect(branchOf("refs/pull/12/head")).toBe("#12");
  });

  test("a pull request merge ref is #N", () => {
    expect(branchOf("refs/pull/7/merge")).toBe("#7");
  });

  test.each(["main", "refs/tags/v1.0.0", "0123456789abcdef", ""])(
    "any other ref (%s) is returned as given",
    (ref) => {
      expect(branchOf(ref)).toBe(ref);
    },
  );
});

describe("shortSha", () => {
  test("is the first seven characters", () => {
    expect(shortSha("0123456789abcdef0123456789abcdef01234567")).toBe(
      "0123456",
    );
  });

  test("a sha of seven or fewer characters is unchanged", () => {
    expect(shortSha("abcdefg")).toBe("abcdefg");
    expect(shortSha("abc")).toBe("abc");
  });
});

describe("deploymentDuration", () => {
  const START = iso(NOW - 5 * MINUTE);

  test("the recorded build time wins", () => {
    expect(
      deploymentDuration(
        deployment({
          buildDurationMs: 42 * SECOND,
          startedAt: START,
          readyAt: iso(NOW),
        }),
        NOW,
      ),
    ).toBe(42 * SECOND);
  });

  test("a recorded build time of zero is still used", () => {
    expect(
      deploymentDuration(
        deployment({ buildDurationMs: 0, startedAt: START, readyAt: iso(NOW) }),
        NOW,
      ),
    ).toBe(0);
  });

  test("never started is null, even while open", () => {
    expect(deploymentDuration(deployment({ status: "ready" }), NOW)).toBeNull();
    expect(
      deploymentDuration(deployment({ status: "queued" }), NOW),
    ).toBeNull();
  });

  test("a finished deploy is ready minus start", () => {
    expect(
      deploymentDuration(
        deployment({
          status: "ready",
          startedAt: START,
          readyAt: iso(NOW - 2 * MINUTE),
        }),
        NOW,
      ),
    ).toBe(3 * MINUTE);
  });

  test.each(OPEN)("a %s deploy is now minus start", (status) => {
    expect(
      deploymentDuration(deployment({ status, startedAt: START }), NOW),
    ).toBe(5 * MINUTE);
  });

  test("a deploy that ended without becoming ready is null", () => {
    expect(
      deploymentDuration(
        deployment({ status: "failed", startedAt: START }),
        NOW,
      ),
    ).toBeNull();
  });

  test("ready before start is never negative", () => {
    const result = deploymentDuration(
      deployment({
        status: "ready",
        startedAt: iso(NOW),
        readyAt: iso(NOW - MINUTE),
      }),
      NOW,
    );
    expect(result === null || result >= 0).toBe(true);
  });

  test("an open deploy that starts after now is never negative", () => {
    const result = deploymentDuration(
      deployment({ status: "building", startedAt: iso(NOW + MINUTE) }),
      NOW,
    );
    expect(result === null || result >= 0).toBe(true);
  });
});

describe("isOpenOperation", () => {
  test.each([...OPERATION_STATUSES])("%s", (status) => {
    expect(
      isOpenOperation(
        operation({
          target: "/resourceGroups/g",
          status,
          startedAt: iso(NOW),
          endedAt: null,
        }),
      ),
    ).toBe(status === "Accepted" || status === "Running");
  });
});

describe("operationDuration", () => {
  test("is end minus start when ended", () => {
    const op = operation({
      target: "/resourceGroups/g",
      status: "Succeeded",
      startedAt: iso(NOW - 3 * MINUTE),
      endedAt: iso(NOW - MINUTE),
    });
    expect(operationDuration(op, NOW)).toBe(2 * MINUTE);
  });

  test("is now minus start while running", () => {
    const op = operation({
      target: "/resourceGroups/g",
      status: "Running",
      startedAt: iso(NOW - 90 * SECOND),
      endedAt: null,
    });
    expect(operationDuration(op, NOW)).toBe(90 * SECOND);
  });

  test("an end before the start is zero", () => {
    const op = operation({
      target: "/resourceGroups/g",
      status: "Failed",
      startedAt: iso(NOW),
      endedAt: iso(NOW - MINUTE),
    });
    expect(operationDuration(op, NOW)).toBe(0);
  });

  test("a start after now is zero while running", () => {
    const op = operation({
      target: "/resourceGroups/g",
      status: "Accepted",
      startedAt: iso(NOW + MINUTE),
      endedAt: null,
    });
    expect(operationDuration(op, NOW)).toBe(0);
  });
});

describe("splitOperations", () => {
  test("separates open from finished, keeping input order in each", () => {
    const at = iso(NOW);
    const ops = [
      operation({
        target: "t1",
        status: "Succeeded",
        startedAt: at,
        endedAt: at,
      }),
      operation({
        target: "t2",
        status: "Running",
        startedAt: at,
        endedAt: null,
      }),
      operation({ target: "t3", status: "Failed", startedAt: at, endedAt: at }),
      operation({
        target: "t4",
        status: "Accepted",
        startedAt: at,
        endedAt: null,
      }),
      operation({
        target: "t5",
        status: "Canceled",
        startedAt: at,
        endedAt: at,
      }),
      operation({
        target: "t6",
        status: "Running",
        startedAt: at,
        endedAt: null,
      }),
    ];
    const result = splitOperations(ops);
    expect(result.running.map((op) => op.target)).toEqual(["t2", "t4", "t6"]);
    expect(result.finished.map((op) => op.target)).toEqual(["t1", "t3", "t5"]);
  });

  test("an empty list splits into two empty lists", () => {
    expect(splitOperations([])).toEqual({ running: [], finished: [] });
  });
});
