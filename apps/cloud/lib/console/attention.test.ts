import { describe, expect, test } from "bun:test";
import type { DeploymentKind, DeploymentStatus } from "@repo/schemas/cloud";
import type { DeploymentFeedItem } from "@repo/schemas/platform";

import {
  type AttentionItem,
  type AttentionKind,
  buildAttention,
  type ConsoleAttentionItem,
  failedDeployments,
  withDeploymentAttention,
} from "./attention";
import {
  DAY,
  deploymentOutcome,
  HOUR,
  iso,
  MINUTE,
  NOW,
  operation,
  postgres,
  secret,
  site,
} from "./test-fixtures";

const failedOld = site("shortn-prod", "web", {
  state: "Failed",
  modifiedAt: iso(NOW - 2 * HOUR),
});
const failedNew = postgres("shortn-prod", "db", {
  state: "Failed",
  modifiedAt: iso(NOW - HOUR),
});
const healthy = site("shortn-prod", "api");
const busy = site("shortn-prod", "worker", { state: "Updating" });

const opOld = operation({
  target: healthy.id,
  status: "Failed",
  startedAt: iso(NOW - 3 * HOUR - MINUTE),
  endedAt: iso(NOW - 3 * HOUR),
});
const opNew = operation({
  target: busy.id,
  status: "Failed",
  startedAt: iso(NOW - 30 * MINUTE - MINUTE),
  endedAt: iso(NOW - 30 * MINUTE),
});
const opStale = operation({
  target: healthy.id,
  status: "Failed",
  startedAt: iso(NOW - 30 * HOUR - MINUTE),
  endedAt: iso(NOW - 30 * HOUR),
});
const opOnFailed = operation({
  target: failedOld.id,
  status: "Failed",
  startedAt: iso(NOW - 2 * HOUR - MINUTE),
  endedAt: iso(NOW - 2 * HOUR),
});
const opSucceeded = operation({
  target: healthy.id,
  status: "Succeeded",
  startedAt: iso(NOW - HOUR - MINUTE),
  endedAt: iso(NOW - HOUR),
});
const opDeleted = operation({
  target: "/resourceGroups/shortn-prod/providers/Deniz.Web/sites/gone",
  status: "Failed",
  startedAt: iso(NOW - 5 * HOUR - MINUTE),
  endedAt: iso(NOW - 5 * HOUR),
});

const expiredRecent = secret("shortn-prod", "kv", "expired-recent", {
  expiresAt: iso(NOW - DAY),
});
const expiredLong = secret("shortn-prod", "kv", "expired-long", {
  expiresAt: iso(NOW - 5 * DAY),
});
const expiringSoon = secret("shortn-prod", "kv", "soon", {
  expiresAt: iso(NOW + 2 * DAY),
});
const expiringLater = secret("shortn-prod", "kv", "later", {
  expiresAt: iso(NOW + 10 * DAY),
});
const notYet = secret("shortn-prod", "kv", "not-yet", {
  expiresAt: iso(NOW + 20 * DAY),
});
const noExpiry = secret("shortn-prod", "kv", "forever");

function build(): AttentionItem[] {
  return buildAttention({
    resources: [failedOld, healthy, failedNew, busy],
    secrets: [
      expiringLater,
      noExpiry,
      expiredRecent,
      notYet,
      expiringSoon,
      expiredLong,
    ],
    operations: [opSucceeded, opOld, opOnFailed, opStale, opNew, opDeleted],
    now: NOW,
  });
}

function ofKind(items: AttentionItem[], kind: AttentionKind): AttentionItem[] {
  return items.filter((item) => item.kind === kind);
}

describe("buildAttention failed resources", () => {
  test("every failed resource is listed as critical", () => {
    const failed = ofKind(build(), "failed");
    expect(failed.map((item) => item.resourceId).sort()).toEqual(
      [failedNew.id, failedOld.id].sort(),
    );
    expect(failed.every((item) => item.severity === "critical")).toBe(true);
  });

  test("resources that are not failed are not listed", () => {
    const ids = ofKind(build(), "failed").map((item) => item.resourceId);
    expect(ids).not.toContain(healthy.id);
    expect(ids).not.toContain(busy.id);
  });

  test("a failed resource row names the resource and its group", () => {
    const row = ofKind(build(), "failed").find(
      (item) => item.resourceId === failedNew.id,
    );
    expect(row?.name).toBe("db");
    expect(row?.group).toBe("shortn-prod");
  });
});

describe("buildAttention operations", () => {
  test("failed operations within the last 24h are listed", () => {
    const targets = ofKind(build(), "operation").map((item) => item.resourceId);
    expect(targets).toContain(healthy.id);
    expect(targets).toContain(busy.id);
  });

  test("a failed operation on a deleted resource is still listed", () => {
    const targets = ofKind(build(), "operation").map((item) => item.resourceId);
    expect(targets).toContain(opDeleted.target);
  });

  test("failed operations older than 24h are left out", () => {
    const only = buildAttention({
      resources: [],
      secrets: [],
      operations: [opStale],
      now: NOW,
    });
    expect(only).toEqual([]);
  });

  test("operations that did not fail are left out", () => {
    const only = buildAttention({
      resources: [],
      secrets: [],
      operations: [opSucceeded],
      now: NOW,
    });
    expect(only).toEqual([]);
  });

  test("a failed operation on a resource already listed as failed is left out", () => {
    const items = build();
    const operationTargets = ofKind(items, "operation").map(
      (item) => item.resourceId,
    );
    expect(operationTargets).not.toContain(failedOld.id);
    expect(operationTargets).toHaveLength(3);
  });

  test("operations are newest first", () => {
    expect(ofKind(build(), "operation").map((item) => item.resourceId)).toEqual(
      [busy.id, healthy.id, opDeleted.target],
    );
  });
});

describe("buildAttention secrets", () => {
  test("an expired secret is critical", () => {
    const rows = ofKind(build(), "secret").filter(
      (item) => item.severity === "critical",
    );
    expect(rows.map((item) => item.resourceId).sort()).toEqual(
      [expiredLong.id, expiredRecent.id].sort(),
    );
  });

  test("a secret expiring within 14 days is a warning", () => {
    const rows = ofKind(build(), "secret").filter(
      (item) => item.severity === "warning",
    );
    expect(rows.map((item) => item.resourceId).sort()).toEqual(
      [expiringLater.id, expiringSoon.id].sort(),
    );
  });

  test("secrets expiring later than 14 days, or never, are left out", () => {
    const ids = ofKind(build(), "secret").map((item) => item.resourceId);
    expect(ids).not.toContain(notYet.id);
    expect(ids).not.toContain(noExpiry.id);
  });

  test("a secret row's time is its expiry", () => {
    const row = ofKind(build(), "secret").find(
      (item) => item.resourceId === expiringSoon.id,
    );
    expect(Date.parse(row?.at ?? "")).toBe(NOW + 2 * DAY);
  });
});

describe("buildAttention order", () => {
  const KIND_RANK: Record<AttentionKind, number> = {
    failed: 0,
    operation: 1,
    secret: 2,
  };
  const SEVERITY_RANK = { critical: 0, warning: 1 };

  test("critical rows come before warnings", () => {
    const severities = build().map((item) => SEVERITY_RANK[item.severity]);
    expect(severities).toEqual([...severities].sort((a, b) => a - b));
  });

  test("within a severity, failed resources come before operations, then secrets", () => {
    const items = build();
    for (const severity of ["critical", "warning"] as const) {
      const ranks = items
        .filter((item) => item.severity === severity)
        .map((item) => KIND_RANK[item.kind]);
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    }
  });

  test("failed resources are newest first", () => {
    expect(ofKind(build(), "failed").map((item) => item.resourceId)).toEqual([
      failedNew.id,
      failedOld.id,
    ]);
  });

  test("secrets run soonest expiry first within a severity", () => {
    const secrets = ofKind(build(), "secret").map((item) => item.resourceId);
    expect(secrets).toEqual([
      expiredLong.id,
      expiredRecent.id,
      expiringSoon.id,
      expiringLater.id,
    ]);
  });

  test("failed resources lead and expiring-secret warnings close the list", () => {
    const items = build();
    expect(items.slice(0, 2).map((item) => item.resourceId)).toEqual([
      failedNew.id,
      failedOld.id,
    ]);
    expect(items.slice(-2).map((item) => item.resourceId)).toEqual([
      expiringSoon.id,
      expiringLater.id,
    ]);
  });

  test("keys are unique", () => {
    const keys = build().map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("the order does not depend on the input order", () => {
    const reversed = buildAttention({
      resources: [busy, failedNew, healthy, failedOld],
      secrets: [
        expiredLong,
        expiringSoon,
        notYet,
        expiredRecent,
        noExpiry,
        expiringLater,
      ],
      operations: [opDeleted, opNew, opStale, opOnFailed, opOld, opSucceeded],
      now: NOW,
    });
    expect(reversed).toEqual(build());
  });
});

let deploymentCounter = 0;

function deployment(input: {
  site: string;
  group?: string;
  kind?: DeploymentKind;
  status: DeploymentStatus;
  createdAt: number;
  gitSha?: string;
}): DeploymentFeedItem {
  deploymentCounter += 1;
  const suffix = deploymentCounter.toString(16).padStart(12, "0");
  const group = input.group ?? "shortn-prod";
  return {
    id: `00000000-0000-4000-a000-${suffix}`,
    siteId: `/resourceGroups/${group}/providers/Deniz.Web/sites/${input.site}`,
    site: input.site,
    group,
    kind: input.kind ?? "production",
    status: input.status,
    ...deploymentOutcome(input.status),
    gitRef: "refs/heads/main",
    gitSha: input.gitSha ?? "abcdef0123456789abcdef0123456789abcdef01",
    gitMessage: null,
    hostname: `${input.site}.example.com`,
    createdAt: iso(input.createdAt),
    startedAt: iso(input.createdAt + MINUTE),
    readyAt: null,
    buildDurationMs: null,
    screenshot: false,
  };
}

const webProdFailed = deployment({
  site: "web",
  status: "failed",
  createdAt: NOW - HOUR,
  gitSha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
});
const webProdOlderFailed = deployment({
  site: "web",
  status: "failed",
  createdAt: NOW - 3 * HOUR,
});
const webPreviewReady = deployment({
  site: "web",
  kind: "preview",
  status: "ready",
  createdAt: NOW - 30 * MINUTE,
});
const webPreviewFailed = deployment({
  site: "web",
  kind: "preview",
  status: "failed",
  createdAt: NOW - 2 * HOUR,
});
const apiPreviewFailed = deployment({
  site: "api",
  kind: "preview",
  status: "failed",
  createdAt: NOW - 5 * HOUR,
  gitSha: "2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
});
const apiProdStale = deployment({
  site: "api",
  status: "failed",
  createdAt: NOW - 25 * HOUR,
});
const workerFailed = deployment({
  site: "worker",
  status: "failed",
  createdAt: NOW - 2 * HOUR,
});
const workerQueuedLater = deployment({
  site: "worker",
  status: "queued",
  createdAt: NOW - HOUR,
});
const otherGroupWebFailed = deployment({
  site: "web",
  group: "other-prod",
  status: "failed",
  createdAt: NOW - 4 * HOUR,
});
const otherGroupWebReadyEarlier = deployment({
  site: "web",
  group: "other-prod",
  status: "ready",
  createdAt: NOW - 6 * HOUR,
});
const nearlyADayFailed = deployment({
  site: "edge",
  status: "failed",
  createdAt: NOW - 23 * HOUR,
});

const FEED: DeploymentFeedItem[] = [
  webProdOlderFailed,
  apiProdStale,
  webPreviewReady,
  workerQueuedLater,
  nearlyADayFailed,
  webProdFailed,
  otherGroupWebReadyEarlier,
  apiPreviewFailed,
  workerFailed,
  webPreviewFailed,
  otherGroupWebFailed,
];

const EXPECTED_FAILED = [
  webProdFailed,
  otherGroupWebFailed,
  apiPreviewFailed,
  nearlyADayFailed,
];

describe("failedDeployments", () => {
  test("lists the newest run of each site and kind when it failed in the last day, newest first", () => {
    expect(failedDeployments(FEED, NOW)).toEqual(EXPECTED_FAILED);
  });

  test("a failure replaced by a later failure of the same site and kind is not listed", () => {
    expect(failedDeployments(FEED, NOW)).not.toContain(webProdOlderFailed);
  });

  test("a failure replaced by a later run of any status is not listed", () => {
    const ids = failedDeployments(FEED, NOW).map((item) => item.id);
    expect(ids).not.toContain(webPreviewFailed.id);
    expect(ids).not.toContain(workerFailed.id);
  });

  test("a failure older than a day is not listed", () => {
    expect(failedDeployments(FEED, NOW).map((item) => item.id)).not.toContain(
      apiProdStale.id,
    );
  });

  test("sites with the same name in different groups are separate", () => {
    expect(
      failedDeployments([webProdFailed, otherGroupWebFailed], NOW),
    ).toEqual([webProdFailed, otherGroupWebFailed]);
  });

  test("a production and a preview failure of one site are both listed", () => {
    const prod = deployment({
      site: "solo",
      status: "failed",
      createdAt: NOW - HOUR,
    });
    const preview = deployment({
      site: "solo",
      kind: "preview",
      status: "failed",
      createdAt: NOW - 2 * HOUR,
    });
    expect(failedDeployments([preview, prod], NOW)).toEqual([prod, preview]);
  });

  test("input order does not matter", () => {
    expect(failedDeployments([...FEED].reverse(), NOW)).toEqual(
      EXPECTED_FAILED,
    );
    const rotated = [...FEED.slice(4), ...FEED.slice(0, 4)];
    expect(failedDeployments(rotated, NOW)).toEqual(EXPECTED_FAILED);
  });

  test("no deployments gives none", () => {
    expect(failedDeployments([], NOW)).toEqual([]);
  });

  test("only successful runs gives none", () => {
    expect(failedDeployments([webPreviewReady], NOW)).toEqual([]);
  });
});

function item(
  kind: AttentionItem["kind"],
  resourceId: string,
  at: number,
  severity: AttentionItem["severity"] = "critical",
): AttentionItem {
  return {
    key: `${kind}:${resourceId}`,
    kind,
    severity,
    resourceId,
    name: resourceId.split("/").at(-1) ?? resourceId,
    group: "shortn-prod",
    reason: kind,
    at: iso(at),
  };
}

const failedA = item("failed", "/r/a", NOW - HOUR);
const failedB = item("failed", "/r/b", NOW - 2 * HOUR);
const opCritical = item("operation", "/r/c", NOW - 30 * MINUTE);
const opWarning = item("operation", "/r/d", NOW - HOUR, "warning");
const secretRow = item("secret", "/r/e", NOW + DAY, "warning");

describe("withDeploymentAttention", () => {
  const twoFailures = [webProdFailed, apiPreviewFailed];

  test("puts failed deployments after the failed resources and before the rest", () => {
    const keys = withDeploymentAttention(
      [failedA, failedB, opCritical, opWarning, secretRow],
      twoFailures,
      NOW,
    ).map((row) => row.key);
    expect(keys).toEqual([
      failedA.key,
      failedB.key,
      `deployment:${webProdFailed.id}`,
      `deployment:${apiPreviewFailed.id}`,
      opCritical.key,
      opWarning.key,
      secretRow.key,
    ]);
  });

  test("with no failed resources the deployments come first", () => {
    const keys = withDeploymentAttention(
      [opCritical, secretRow],
      twoFailures,
      NOW,
    ).map((row) => row.key);
    expect(keys).toEqual([
      `deployment:${webProdFailed.id}`,
      `deployment:${apiPreviewFailed.id}`,
      opCritical.key,
      secretRow.key,
    ]);
  });

  test("with only failed resources the deployments come last", () => {
    const keys = withDeploymentAttention([failedA], twoFailures, NOW).map(
      (row) => row.key,
    );
    expect(keys).toEqual([
      failedA.key,
      `deployment:${webProdFailed.id}`,
      `deployment:${apiPreviewFailed.id}`,
    ]);
  });

  test("with no failed deployments the rows are unchanged", () => {
    const items = [failedA, opCritical, secretRow];
    expect(
      withDeploymentAttention(items, [webPreviewReady, workerQueuedLater], NOW),
    ).toEqual(items);
  });

  test("lists only what failedDeployments keeps, in its order", () => {
    const deploymentIds = withDeploymentAttention([failedA], FEED, NOW).flatMap(
      (row) => (row.kind === "deployment" ? [row.deploymentId] : []),
    );
    expect(deploymentIds).toEqual(EXPECTED_FAILED.map((d) => d.id));
  });

  test("a deployment row is critical and names the deployment and its short sha", () => {
    const row = withDeploymentAttention([], [webProdFailed], NOW)[0];
    expect(row).toMatchObject({
      key: `deployment:${webProdFailed.id}`,
      kind: "deployment",
      severity: "critical",
      reason: "Deploy failed · 1111111",
      at: webProdFailed.createdAt,
      deploymentId: webProdFailed.id,
    });
  });

  test("the short sha is the first seven characters", () => {
    const row = withDeploymentAttention([], [apiPreviewFailed], NOW)[0];
    expect(row?.reason).toBe("Deploy failed · 2222222");
  });

  test("keeps the existing rows as they were", () => {
    const rows: ConsoleAttentionItem[] = withDeploymentAttention(
      [failedA, opCritical],
      [webProdFailed],
      NOW,
    );
    expect(rows[0]).toEqual(failedA);
    expect(rows[2]).toEqual(opCritical);
  });

  test("works on buildAttention's own rows", () => {
    const built = build();
    const failedCount = ofKind(built, "failed").length;
    const rows = withDeploymentAttention(built, [webProdFailed], NOW);
    expect(rows).toHaveLength(built.length + 1);
    expect(rows[failedCount]?.kind).toBe("deployment");
    expect(rows.filter((row) => row.kind !== "deployment")).toEqual(built);
  });
});
