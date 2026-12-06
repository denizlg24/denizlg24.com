import { describe, expect, test } from "bun:test";

import {
  type AttentionItem,
  type AttentionKind,
  buildAttention,
} from "./attention";
import {
  DAY,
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
