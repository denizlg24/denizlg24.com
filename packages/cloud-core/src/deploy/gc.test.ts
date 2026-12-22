import { describe, expect, it } from "bun:test";

import {
  type CloudflareDnsRecord,
  parseForgeRecordComment,
} from "./cloudflare-dns";
import {
  type DeploymentDnsCandidate,
  type ForgeKeepCandidate,
  planDeploymentDnsCleanup,
  planForgeDnsReconciliation,
  selectForgeKeepSet,
  targetsPinnedToDeploymentHostname,
} from "./gc";

function candidate(
  overrides: Partial<ForgeKeepCandidate> & { id: string },
): ForgeKeepCandidate {
  return {
    targetId: "target-a",
    status: "superseded",
    imageTag: `forge/app:${overrides.id}`,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    ...overrides,
  };
}

function record(
  overrides: Partial<CloudflareDnsRecord> & { id: string },
): CloudflareDnsRecord {
  return {
    name: `${overrides.id}.denizlg24.com`,
    type: "CNAME",
    content: "tunnel.cfargotunnel.com",
    proxied: true,
    comment: null,
    ...overrides,
  };
}

describe("parseForgeRecordComment", () => {
  it("reads both subject kinds", () => {
    expect(parseForgeRecordComment("forge deployment abc")).toEqual({
      kind: "deployment",
      id: "abc",
    });
    expect(parseForgeRecordComment("forge domain xyz")).toEqual({
      kind: "domain",
      id: "xyz",
    });
  });

  it("refuses anything it does not fully understand", () => {
    // A record this cannot read is one a newer writer created, and deleting
    // what you failed to parse is the worst possible reconciler behaviour.
    expect(parseForgeRecordComment(null)).toBeNull();
    expect(parseForgeRecordComment("cloud panel")).toBeNull();
    expect(parseForgeRecordComment("forge deployment")).toBeNull();
    expect(parseForgeRecordComment("forge widget abc")).toBeNull();
    expect(parseForgeRecordComment("forge deployment abc extra")).toBeNull();
  });
});

describe("selectForgeKeepSet", () => {
  it("keeps every live deployment, in flight or ready", () => {
    const keep = selectForgeKeepSet(
      [
        candidate({ id: "queued", status: "queued" }),
        candidate({ id: "building", status: "building" }),
        candidate({ id: "deploying", status: "deploying" }),
        candidate({ id: "ready", status: "ready" }),
        candidate({ id: "failed", status: "failed" }),
        candidate({ id: "superseded", status: "superseded" }),
      ],
      0,
    );
    expect(keep.keepDeploymentIds.sort()).toEqual([
      "building",
      "deploying",
      "queued",
      "ready",
    ]);
    // A live deployment's image is kept whatever the retention count says.
    expect(keep.keepImageTags).toContain("forge/app:ready");
    expect(keep.keepImageTags).not.toContain("forge/app:failed");
  });

  /**
   * The agent reserves an image tag on the row before it builds, so GC cannot
   * reap the image in the window between the build finishing and the container
   * starting. A build that then fails leaves a tag naming an image that never
   * existed; spending a retention slot on it would reap a real older image in
   * its place, which at the shipped retention of one means every rollback
   * rebuilds.
   */
  it("does not spend a retention slot on a run that never shipped", () => {
    const keep = selectForgeKeepSet(
      [
        candidate({
          id: "shipped",
          targetId: "a",
          status: "superseded",
          createdAt: new Date("2026-08-01T00:00:00Z"),
        }),
        candidate({
          id: "broken",
          targetId: "a",
          status: "failed",
          createdAt: new Date("2026-08-02T00:00:00Z"),
        }),
      ],
      1,
    );

    expect(keep.keepImageTags).toContain("forge/app:shipped");
    expect(keep.keepImageTags).not.toContain("forge/app:broken");
  });

  it("keeps the newest N images per target, counted separately", () => {
    const rows = [
      candidate({
        id: "a1",
        targetId: "a",
        createdAt: new Date("2026-08-01T00:00:00Z"),
      }),
      candidate({
        id: "a2",
        targetId: "a",
        createdAt: new Date("2026-08-02T00:00:00Z"),
      }),
      candidate({
        id: "a3",
        targetId: "a",
        createdAt: new Date("2026-08-03T00:00:00Z"),
      }),
      candidate({
        id: "b1",
        targetId: "b",
        createdAt: new Date("2026-07-01T00:00:00Z"),
      }),
    ];
    const keep = selectForgeKeepSet(rows, 2);
    expect(keep.keepImageTags.sort()).toEqual([
      "forge/app:a2",
      "forge/app:a3",
      "forge/app:b1",
    ]);
    expect(keep.keepDeploymentIds).toEqual([]);
  });

  // The shipped default. Every retained image is a full layer set on a disk with
  // none to spare, and it shows in the images list as something with no container
  // that reads as garbage.
  it("keeps only the newest build per target at the default retention of one", () => {
    const keep = selectForgeKeepSet(
      [
        candidate({
          id: "old",
          targetId: "a",
          createdAt: new Date("2026-08-01T00:00:00Z"),
        }),
        candidate({
          id: "newest",
          targetId: "a",
          createdAt: new Date("2026-08-03T00:00:00Z"),
        }),
        candidate({
          id: "live",
          targetId: "a",
          status: "ready",
          createdAt: new Date("2026-07-01T00:00:00Z"),
        }),
      ],
      1,
    );
    // The live deployment's image survives on its own account, and does not
    // consume the retention slot — otherwise a retention of one would keep only
    // what is already running and nothing would be warm for a rollback.
    expect(keep.keepImageTags.sort()).toEqual([
      "forge/app:live",
      "forge/app:newest",
    ]);
    expect(keep.keepImageTags).not.toContain("forge/app:old");
  });

  it("does not let a live image consume the retention slot", () => {
    const keep = selectForgeKeepSet(
      [
        candidate({
          id: "live",
          targetId: "a",
          status: "ready",
          createdAt: new Date("2026-08-03T00:00:00Z"),
        }),
        candidate({
          id: "previous",
          targetId: "a",
          createdAt: new Date("2026-08-02T00:00:00Z"),
        }),
        candidate({
          id: "older",
          targetId: "a",
          createdAt: new Date("2026-08-01T00:00:00Z"),
        }),
      ],
      1,
    );
    // The newest row is the live one. Its tag is protected already, so the single
    // retention slot has to go to the build behind it.
    expect(keep.keepImageTags.sort()).toEqual([
      "forge/app:live",
      "forge/app:previous",
    ]);
    expect(keep.keepImageTags).not.toContain("forge/app:older");
  });

  it("ignores insertion order when ranking a target's builds", () => {
    const keep = selectForgeKeepSet(
      [
        candidate({ id: "old", createdAt: new Date("2026-01-01T00:00:00Z") }),
        candidate({ id: "new", createdAt: new Date("2026-08-01T00:00:00Z") }),
      ],
      1,
    );
    expect(keep.keepImageTags).toEqual(["forge/app:new"]);
  });

  it("skips deployments that never produced an image", () => {
    const keep = selectForgeKeepSet(
      [candidate({ id: "none", imageTag: null, status: "failed" })],
      3,
    );
    expect(keep.keepImageTags).toEqual([]);
  });
});

describe("planDeploymentDnsCleanup", () => {
  function deployment(
    overrides: Partial<DeploymentDnsCandidate> & { id: string },
  ): DeploymentDnsCandidate {
    return {
      targetId: "target-a",
      environmentId: null,
      hostname: `${overrides.id}.denizlg24.com`,
      kind: "production",
      status: "ready",
      readyAt: new Date("2026-08-10T12:00:00Z"),
      dnsRecordId: `record-${overrides.id}`,
      ...overrides,
    };
  }

  it("removes terminal records and production records replaced by stable domains", () => {
    const candidates = planDeploymentDnsCleanup(
      [
        deployment({ id: "production" }),
        deployment({ id: "preview", kind: "preview" }),
        deployment({ id: "superseded", status: "superseded" }),
      ],
      new Set(["target-a"]),
      new Set(),
    );

    expect(candidates.map((row) => row.id)).toEqual([
      "production",
      "superseded",
    ]);
  });

  it("keeps the production record until a stable domain is active", () => {
    expect(
      planDeploymentDnsCleanup(
        [deployment({ id: "production" })],
        new Set(),
        new Set(),
      ),
    ).toEqual([]);
  });

  it("removes an environment record once the environment has its own", () => {
    const candidates = planDeploymentDnsCleanup(
      [deployment({ id: "staging", kind: "environment", environmentId: "e1" })],
      new Set(),
      new Set(),
      new Set(["e1"]),
    );

    expect(candidates.map((row) => row.id)).toEqual(["staging"]);
  });

  it("keeps an environment record while the environment has no hostname record", () => {
    // Provisioning the environment's own record is best-effort, and a
    // deployment whose per-deployment name is the only one that resolves must
    // keep it or the environment is unreachable.
    expect(
      planDeploymentDnsCleanup(
        [
          deployment({
            id: "staging",
            kind: "environment",
            environmentId: "e1",
          }),
        ],
        new Set(),
        new Set(),
        new Set(),
      ),
    ).toEqual([]);
  });

  it("never treats an environment as an external CNAME target", () => {
    // Only production is ever named as one; an environment hostname is
    // generated here and handed to nobody.
    const candidates = planDeploymentDnsCleanup(
      [deployment({ id: "staging", kind: "environment", environmentId: "e1" })],
      new Set(),
      new Set(["target-a"]),
      new Set(["e1"]),
    );

    expect(candidates.map((row) => row.id)).toEqual(["staging"]);
  });

  it("keeps ready production records that may be external CNAME targets", () => {
    const candidates = planDeploymentDnsCleanup(
      [
        deployment({ id: "old-production", status: "superseded" }),
        deployment({
          id: "never-ready",
          status: "superseded",
          readyAt: null,
        }),
        deployment({
          id: "old-preview",
          kind: "preview",
          status: "superseded",
        }),
      ],
      new Set(["target-a"]),
      new Set(["target-a"]),
    );

    expect(candidates.map((row) => row.id)).toEqual([
      "never-ready",
      "old-preview",
    ]);
  });
});

describe("planForgeDnsReconciliation", () => {
  const known = {
    deploymentIds: new Set(["live"]),
    domainIds: new Set(["kept"]),
  };

  it("removes only managed records whose row is gone", () => {
    const removed = planForgeDnsReconciliation(
      [
        record({ id: "1", comment: "forge deployment live" }),
        record({ id: "2", comment: "forge deployment vanished" }),
        record({ id: "3", comment: "forge domain kept" }),
        record({ id: "4", comment: "forge domain vanished" }),
      ],
      known,
    );
    expect(removed.map((r) => r.id)).toEqual(["2", "4"]);
  });

  it("never touches a record it did not create", () => {
    const removed = planForgeDnsReconciliation(
      [
        record({ id: "1", comment: null }),
        record({ id: "2", comment: "the admin panel" }),
        record({ id: "3", comment: "forge something-else vanished" }),
      ],
      known,
    );
    expect(removed).toEqual([]);
  });

  it("does not cross the two id namespaces", () => {
    // A domain id that happens to match a deployment id must not save the
    // record — they are different tables and uuids collide only by accident.
    const removed = planForgeDnsReconciliation(
      [record({ id: "1", comment: "forge domain live" })],
      known,
    );
    expect(removed.map((r) => r.id)).toEqual(["1"]);
  });
});

describe("targetsPinnedToDeploymentHostname", () => {
  it("pins a target whose only live domains are custom hostnames", () => {
    expect(
      targetsPinnedToDeploymentHostname([
        { targetId: "target-a", mode: "custom_hostname" },
        { targetId: "target-a", mode: "custom_hostname" },
      ]),
    ).toEqual(new Set(["target-a"]));
  });

  it("does not pin a target that also has a managed-zone domain", () => {
    expect(
      targetsPinnedToDeploymentHostname([
        { targetId: "target-a", mode: "custom_hostname" },
        { targetId: "target-a", mode: "zone_record" },
      ]),
    ).toEqual(new Set());
  });

  it("does not pin a target with only managed-zone domains", () => {
    expect(
      targetsPinnedToDeploymentHostname([
        { targetId: "target-a", mode: "zone_record" },
      ]),
    ).toEqual(new Set());
  });

  it("decides each target on its own domains", () => {
    expect(
      targetsPinnedToDeploymentHostname([
        { targetId: "target-a", mode: "zone_record" },
        { targetId: "target-b", mode: "custom_hostname" },
        { targetId: "target-a", mode: "custom_hostname" },
        { targetId: "target-c", mode: "zone_record" },
      ]),
    ).toEqual(new Set(["target-b"]));
  });

  it("pins nothing when there are no live domains", () => {
    expect(targetsPinnedToDeploymentHostname([])).toEqual(new Set());
  });
});
