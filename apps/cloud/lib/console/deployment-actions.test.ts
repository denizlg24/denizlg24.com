import { describe, expect, test } from "bun:test";
import {
  DEPLOYMENT_KINDS,
  DEPLOYMENT_STATUSES,
  type DeploymentKind,
  type DeploymentStatus,
} from "@repo/schemas/cloud";

import {
  ACTION_LABEL,
  type DeploymentAction,
  deploymentActions,
  hasRuntime,
  isDestructiveAction,
} from "./deployment-actions";

const OPEN: readonly DeploymentStatus[] = ["queued", "building", "deploying"];

function expectedActions(
  status: DeploymentStatus,
  kind: DeploymentKind,
): DeploymentAction[] {
  if (OPEN.includes(status)) return ["cancel"];
  const actions: DeploymentAction[] = ["redeploy"];
  if (status === "ready" && kind !== "production") actions.push("promote");
  if (status === "superseded" && kind === "production")
    actions.push("rollback");
  return actions;
}

describe("deploymentActions", () => {
  test.each([...OPEN])("an open %s run can only be cancelled", (status) => {
    for (const kind of DEPLOYMENT_KINDS) {
      expect(deploymentActions({ status, kind })).toEqual(["cancel"]);
    }
  });

  test("a ready production deployment can only be redeployed", () => {
    expect(deploymentActions({ status: "ready", kind: "production" })).toEqual([
      "redeploy",
    ]);
  });

  test.each(["preview", "environment"] as const)(
    "a ready %s deployment can be redeployed or promoted",
    (kind) => {
      expect(deploymentActions({ status: "ready", kind })).toEqual([
        "redeploy",
        "promote",
      ]);
    },
  );

  test("a superseded production deployment can be redeployed or rolled back to", () => {
    expect(
      deploymentActions({ status: "superseded", kind: "production" }),
    ).toEqual(["redeploy", "rollback"]);
  });

  test.each(["preview", "environment"] as const)(
    "a superseded %s deployment can only be redeployed",
    (kind) => {
      expect(deploymentActions({ status: "superseded", kind })).toEqual([
        "redeploy",
      ]);
    },
  );

  test.each(["failed", "cancelled", "interrupted"] as const)(
    "a %s deployment can only be redeployed, whatever its kind",
    (status) => {
      for (const kind of DEPLOYMENT_KINDS) {
        expect(deploymentActions({ status, kind })).toEqual(["redeploy"]);
      }
    },
  );

  test("matches the rule for every status and kind", () => {
    for (const status of DEPLOYMENT_STATUSES) {
      for (const kind of DEPLOYMENT_KINDS) {
        expect(deploymentActions({ status, kind })).toEqual(
          expectedActions(status, kind),
        );
      }
    }
  });
});

describe("isDestructiveAction", () => {
  test("redeploy is not destructive", () => {
    expect(isDestructiveAction("redeploy")).toBe(false);
  });

  test.each(["promote", "rollback", "cancel"] as const)(
    "%s is destructive",
    (action) => {
      expect(isDestructiveAction(action)).toBe(true);
    },
  );
});

describe("ACTION_LABEL", () => {
  test.each(["redeploy", "promote", "rollback", "cancel"] as const)(
    "%s has a label",
    (action) => {
      expect(ACTION_LABEL[action].trim().length).toBeGreaterThan(0);
    },
  );
});

describe("hasRuntime", () => {
  test("a ready deployment with a container and no stop time has a runtime", () => {
    expect(
      hasRuntime({ status: "ready", containerId: "abc123", stoppedAt: null }),
    ).toBe(true);
  });

  test("a ready deployment without a container has none", () => {
    expect(
      hasRuntime({ status: "ready", containerId: null, stoppedAt: null }),
    ).toBe(false);
  });

  test("a stopped ready deployment has none", () => {
    expect(
      hasRuntime({
        status: "ready",
        containerId: "abc123",
        stoppedAt: "2026-06-15T12:00:00.000Z",
      }),
    ).toBe(false);
  });

  test.each(DEPLOYMENT_STATUSES.filter((status) => status !== "ready"))(
    "a %s deployment has none, even with a live container",
    (status) => {
      expect(
        hasRuntime({ status, containerId: "abc123", stoppedAt: null }),
      ).toBe(false);
    },
  );
});
