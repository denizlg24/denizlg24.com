import { describe, expect, test } from "bun:test";
import {
  DRIVE_STALE_MS,
  driveHealth,
  driveStateLabel,
  lastDriveBackup,
} from "./drives";
import type { Health, RecoveryDrive } from "./model";

const now = Date.parse("2026-12-03T12:00:00Z");
const fifteenMinutes = 15 * 60 * 1000;
const drive: RecoveryDrive = {
  _id: "recovery-test",
  phase: "connected",
  problem: null,
  health: "Verified",
  mode: "append-only",
  maintenanceUntil: null,
  lastSnapshot: { pi: "2026-12-03T11:00:00Z" },
  freeBytes: 100,
  totalBytes: 1000,
  appVersion: "0.1.0",
  os: "darwin/arm64",
  reportedAt: new Date(now - 60_000).toISOString(),
};
const phases: RecoveryDrive["phase"][] = [
  "no-drive",
  "not-a-recovery-drive",
  "connecting",
  "connected",
  "problem",
];
const reportedAgo = (ms: number) => new Date(now - ms).toISOString();

describe("drive staleness window", () => {
  test("a drive report goes stale after fifteen minutes", () => {
    expect(DRIVE_STALE_MS).toBe(fifteenMinutes);
  });

  test("a report exactly fifteen minutes old is still fresh", () => {
    const edge = { ...drive, reportedAt: reportedAgo(fifteenMinutes) };
    expect(driveHealth(edge, now)).toBe("operational");
    expect(driveStateLabel(edge, now)).toBe("Connected");
  });

  test("a report one millisecond past fifteen minutes is stale", () => {
    const stale = { ...drive, reportedAt: reportedAgo(fifteenMinutes + 1) };
    expect(driveHealth(stale, now)).toBe("unknown");
    expect(driveStateLabel(stale, now)).toBe("Offline");
  });
});

describe("drive health", () => {
  test("a stale report is unknown whatever phase it claimed", () => {
    for (const phase of phases)
      expect(
        driveHealth(
          { ...drive, phase, reportedAt: reportedAgo(fifteenMinutes + 1) },
          now,
        ),
      ).toBe("unknown");
  });

  test("a fresh report maps each phase to its health", () => {
    const expected: Record<RecoveryDrive["phase"], Health> = {
      problem: "degraded",
      "not-a-recovery-drive": "degraded",
      connected: "operational",
      connecting: "unknown",
      "no-drive": "unknown",
    };
    for (const phase of phases)
      expect(driveHealth({ ...drive, phase }, now)).toBe(expected[phase]);
  });

  test("a drive in a maintenance window is still operational", () => {
    expect(
      driveHealth(
        {
          ...drive,
          mode: "maintenance",
          maintenanceUntil: "2026-12-03T14:00:00Z",
        },
        now,
      ),
    ).toBe("operational");
  });
});

describe("drive state label", () => {
  test("a stale report reads Offline whatever phase it claimed", () => {
    for (const phase of phases)
      expect(
        driveStateLabel(
          {
            ...drive,
            phase,
            problem: phase === "problem" ? "Disk full" : null,
            reportedAt: reportedAgo(fifteenMinutes + 1),
          },
          now,
        ),
      ).toBe("Offline");
  });

  test("a problem shows the reported problem text", () => {
    expect(
      driveStateLabel(
        { ...drive, phase: "problem", problem: "Disk is almost full" },
        now,
      ),
    ).toBe("Disk is almost full");
  });

  test("a problem without text reads Problem", () => {
    expect(
      driveStateLabel({ ...drive, phase: "problem", problem: null }, now),
    ).toBe("Problem");
  });

  test("a foreign disk reads Wrong drive plugged in", () => {
    expect(
      driveStateLabel({ ...drive, phase: "not-a-recovery-drive" }, now),
    ).toBe("Wrong drive plugged in");
  });

  test("a connecting drive reads Connecting", () => {
    expect(driveStateLabel({ ...drive, phase: "connecting" }, now)).toBe(
      "Connecting",
    );
  });

  test("no drive reads Drive unplugged", () => {
    expect(driveStateLabel({ ...drive, phase: "no-drive" }, now)).toBe(
      "Drive unplugged",
    );
  });

  test("a connected drive in maintenance reads Maintenance window", () => {
    expect(
      driveStateLabel(
        {
          ...drive,
          mode: "maintenance",
          maintenanceUntil: "2026-12-03T14:00:00Z",
        },
        now,
      ),
    ).toBe("Maintenance window");
  });

  test("a connected drive outside maintenance reads Connected", () => {
    expect(driveStateLabel({ ...drive, mode: "append-only" }, now)).toBe(
      "Connected",
    );
    expect(driveStateLabel({ ...drive, mode: null }, now)).toBe("Connected");
  });
});

describe("last drive backup", () => {
  test("no snapshots means no last backup", () => {
    expect(lastDriveBackup({ ...drive, lastSnapshot: {} })).toBeNull();
  });

  test("a single snapshot is returned in canonical ISO form", () => {
    expect(
      lastDriveBackup({
        ...drive,
        lastSnapshot: { pi: "2026-12-03T10:00:00Z" },
      }),
    ).toBe("2026-12-03T10:00:00.000Z");
  });

  test("the latest snapshot across profiles wins regardless of order", () => {
    const pi = "2026-12-03T10:00:00Z";
    const forge = "2026-12-03T11:30:00Z";
    expect(lastDriveBackup({ ...drive, lastSnapshot: { pi, forge } })).toBe(
      "2026-12-03T11:30:00.000Z",
    );
    expect(lastDriveBackup({ ...drive, lastSnapshot: { forge, pi } })).toBe(
      "2026-12-03T11:30:00.000Z",
    );
  });

  test("snapshots are compared as instants, not as strings", () => {
    expect(
      lastDriveBackup({
        ...drive,
        lastSnapshot: {
          pi: "2026-12-03T13:00:00+02:00",
          forge: "2026-12-03T11:30:00Z",
        },
      }),
    ).toBe("2026-12-03T11:30:00.000Z");
  });
});
