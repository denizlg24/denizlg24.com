import { describe, expect, test } from "bun:test";
import { backupRunSummary, backupStateLabel } from "./backups";
import { drJobs } from "./catalog";
import type { Backup } from "./model";

const now = Date.parse("2026-12-03T12:00:00Z");
const offsite: Backup = {
  id: "dr:forge:offsite",
  name: "Forge · recovery drive copy",
  provider: "dr",
  job: "offsite",
  profile: "forge",
  status: "completed",
  reportedAt: new Date(now).toISOString(),
  runId: "run",
  startedAt: "2026-12-03T11:00:00Z",
  completedAt: "2026-12-03T11:01:00Z",
  lastSuccessAt: "2026-12-03T11:01:00Z",
  nextRunAt: null,
  durationMs: 60000,
  sizeBytes: null,
  enabled: true,
  schedule: null,
  detail: null,
  verification: null,
};
const upToDate = "Up to date · no new snapshots";
const nothingCopied =
  "The recovery drive was already up to date; no new snapshots were transferred.";
const copying =
  "Time to copy new snapshots to the recovery drive and publish their signed manifests.";
const evidence = (snapshotsCopied: number) =>
  `DR_STATUS {"phase":"completed","snapshotsCopied":${snapshotsCopied}}`;

describe("recovery drive copy runs", () => {
  test("a completed copy that moved nothing reads up to date", () => {
    expect(backupStateLabel({ ...offsite, detail: evidence(0) }, now)).toBe(
      upToDate,
    );
  });

  test("a completed copy that moved nothing is summarised as already up to date", () => {
    expect(backupRunSummary({ ...offsite, detail: evidence(0) })).toBe(
      nothingCopied,
    );
  });

  test("a copy that transferred snapshots is not labelled up to date", () => {
    expect(backupStateLabel({ ...offsite, detail: evidence(2) }, now)).not.toBe(
      upToDate,
    );
  });

  test("a copy that transferred snapshots is summarised as copying to the drive", () => {
    expect(backupRunSummary({ ...offsite, detail: evidence(2) })).toBe(copying);
  });

  test("a copy without evidence is summarised as copying to the drive", () => {
    expect(backupRunSummary({ ...offsite, detail: null })).toBe(copying);
  });

  test("a failed copy never reads up to date", () => {
    expect(
      backupStateLabel(
        { ...offsite, status: "failed", detail: evidence(0) },
        now,
      ),
    ).not.toBe(upToDate);
  });

  describe("a stored R2 copy row", () => {
    const r2: Backup = { ...offsite, id: "dr:forge:r2-sync", job: "r2-sync" };

    test("is labelled with its status", () => {
      for (const detail of [evidence(0), evidence(2), null])
        expect(backupStateLabel({ ...r2, detail }, now)).toBe("completed");
      expect(
        backupStateLabel({ ...r2, status: "running", completedAt: null }, now),
      ).toBe("running");
    });

    test("has no run summary", () => {
      for (const detail of [evidence(0), evidence(2), null])
        expect(backupRunSummary({ ...r2, detail })).toBeNull();
    });
  });
});

describe("DR job catalog", () => {
  test("lists the recovery drive copy for both hosts", () => {
    for (const profile of ["pi", "forge"] as const) {
      const entry = drJobs.find((job) => job.id === `dr:${profile}:offsite`);
      expect(entry).toBeDefined();
      expect(entry?.job).toBe("offsite");
      expect(entry?.profile).toBe(profile);
    }
  });

  test("job ids are unique", () => {
    const ids = drJobs.map((job) => job.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
