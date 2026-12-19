import { describe, expect, it } from "bun:test";
import {
  type ForgeHardwareDisk,
  type ForgeMemorySlot,
  type ForgeSensor,
  forgeHardwareDiskSchema,
  forgeMemorySlotSchema,
  forgeSensorSchema,
} from "@repo/schemas/cloud";
import type { z } from "zod";

import {
  diskHealth,
  diskWearPercent,
  formatPowerOn,
  sensorGroups,
  slotSpeedShortfall,
  temperatureShare,
} from "./hardware";

type DiskInput = z.input<typeof forgeHardwareDiskSchema>;

function disk(overrides: Partial<ForgeHardwareDisk> = {}): ForgeHardwareDisk {
  const input: DiskInput = {
    device: "/dev/sda",
    smartAvailable: true,
    smartPassed: true,
    ...overrides,
  };
  return forgeHardwareDiskSchema.parse(input);
}

const nvme = (fields: Partial<NonNullable<ForgeHardwareDisk["nvme"]>>) => ({
  percentageUsed: null,
  availableSparePercent: null,
  availableSpareThresholdPercent: null,
  mediaErrors: null,
  unsafeShutdowns: null,
  criticalWarning: null,
  ...fields,
});

const ata = (fields: Partial<NonNullable<ForgeHardwareDisk["ata"]>>) => ({
  reallocatedSectors: null,
  pendingSectors: null,
  uncorrectableSectors: null,
  lifeRemainingPercent: null,
  ...fields,
});

function slot(overrides: Partial<ForgeMemorySlot> = {}): ForgeMemorySlot {
  return forgeMemorySlotSchema.parse({
    locator: "DIMM_A2",
    populated: true,
    sizeBytes: 16 * 1024 ** 3,
    ...overrides,
  });
}

function sensor(
  chip: string,
  key: string,
  kind: ForgeSensor["kind"],
  value: number,
  limits: { critical?: number | null; max?: number | null } = {},
): ForgeSensor {
  return forgeSensorSchema.parse({
    chip,
    key,
    label: key,
    kind,
    value,
    ...limits,
  });
}

describe("diskWearPercent", () => {
  it("uses NVMe percentage used", () => {
    expect(
      diskWearPercent(
        disk({ kind: "nvme", nvme: nvme({ percentageUsed: 7 }) }),
      ),
    ).toBe(7);
  });

  it("clamps NVMe percentage used above 100", () => {
    expect(
      diskWearPercent(
        disk({ kind: "nvme", nvme: nvme({ percentageUsed: 130 }) }),
      ),
    ).toBe(100);
  });

  it("prefers NVMe over an ATA life attribute", () => {
    expect(
      diskWearPercent(
        disk({
          nvme: nvme({ percentageUsed: 12 }),
          ata: ata({ lifeRemainingPercent: 40 }),
        }),
      ),
    ).toBe(12);
  });

  it("derives wear from an SSD's remaining life", () => {
    expect(
      diskWearPercent(
        disk({ kind: "ssd", ata: ata({ lifeRemainingPercent: 15 }) }),
      ),
    ).toBe(85);
    expect(
      diskWearPercent(
        disk({ kind: "ssd", ata: ata({ lifeRemainingPercent: 100 }) }),
      ),
    ).toBe(0);
  });

  it("falls back to the ATA attribute when the NVMe block has no percentage", () => {
    expect(
      diskWearPercent(
        disk({
          nvme: nvme({ mediaErrors: 0 }),
          ata: ata({ lifeRemainingPercent: 40 }),
        }),
      ),
    ).toBe(60);
  });

  it("clamps derived wear into 0–100", () => {
    expect(
      diskWearPercent(disk({ ata: ata({ lifeRemainingPercent: 110 }) })),
    ).toBe(0);
    expect(
      diskWearPercent(disk({ ata: ata({ lifeRemainingPercent: -5 }) })),
    ).toBe(100);
  });

  it("is null for a spinning disk with no wear reading", () => {
    expect(
      diskWearPercent(
        disk({ kind: "hdd", ata: ata({ reallocatedSectors: 0 }) }),
      ),
    ).toBeNull();
  });

  it("is null for an unreadable disk", () => {
    expect(
      diskWearPercent(disk({ smartAvailable: false, smartPassed: null })),
    ).toBeNull();
  });
});

describe("diskHealth", () => {
  it("is failing when SMART's verdict is failed, whatever else is true", () => {
    expect(diskHealth(disk({ smartPassed: false }))).toBe("failing");
    expect(
      diskHealth(
        disk({
          smartPassed: false,
          attention: ["SMART overall health assessment failed"],
        }),
      ),
    ).toBe("failing");
  });

  it("is unknown when SMART could not be read", () => {
    expect(
      diskHealth(
        disk({
          smartAvailable: false,
          smartPassed: null,
          attention: ["SMART data unavailable"],
        }),
      ),
    ).toBe("unknown");
  });

  it("needs attention when it carries any attention line", () => {
    expect(diskHealth(disk({ attention: ["8 reallocated sectors"] }))).toBe(
      "attention",
    );
  });

  it("is ok when SMART passed and nothing is flagged", () => {
    expect(diskHealth(disk())).toBe("ok");
  });

  it("is ok when SMART is readable without a verdict and nothing is flagged", () => {
    expect(diskHealth(disk({ smartPassed: null }))).toBe("ok");
  });
});

describe("formatPowerOn", () => {
  it.each([
    [null, "—"],
    [-1, "—"],
    [Number.NaN, "—"],
    [Number.POSITIVE_INFINITY, "—"],
  ])("shows a dash for %p", (hours, expected) => {
    expect(formatPowerOn(hours)).toBe(expected);
  });

  it("shows hours below a day, rounded", () => {
    expect(formatPowerOn(0)).toBe("0h");
    expect(formatPowerOn(5)).toBe("5h");
    expect(formatPowerOn(5.4)).toBe("5h");
    expect(formatPowerOn(5.6)).toBe("6h");
    expect(formatPowerOn(23)).toBe("23h");
  });

  it("shows whole days from one day", () => {
    expect(formatPowerOn(24)).toBe("1d");
    expect(formatPowerOn(364 * 24)).toBe("364d");
  });

  it("shows years from 365 days, with remainder days only when non-zero", () => {
    expect(formatPowerOn(8760)).toBe("1y");
    expect(formatPowerOn(8784)).toBe("1y 1d");
    expect(formatPowerOn(2 * 8760)).toBe("2y");
    expect(formatPowerOn((3 * 365 + 40) * 24)).toBe("3y 40d");
  });
});

describe("slotSpeedShortfall", () => {
  it("reports a populated slot configured below its rating", () => {
    expect(
      slotSpeedShortfall(slot({ speedMtps: 3200, configuredSpeedMtps: 2666 })),
    ).toEqual({
      configured: 2666,
      rated: 3200,
    });
  });

  it("is null at rated speed", () => {
    expect(
      slotSpeedShortfall(slot({ speedMtps: 3200, configuredSpeedMtps: 3200 })),
    ).toBeNull();
  });

  it("is null when configured above rated", () => {
    expect(
      slotSpeedShortfall(slot({ speedMtps: 2400, configuredSpeedMtps: 3200 })),
    ).toBeNull();
  });

  it("is null when either speed is unknown", () => {
    expect(
      slotSpeedShortfall(slot({ speedMtps: null, configuredSpeedMtps: 2666 })),
    ).toBeNull();
    expect(
      slotSpeedShortfall(slot({ speedMtps: 3200, configuredSpeedMtps: null })),
    ).toBeNull();
  });

  it("is null for an empty slot even with speeds recorded", () => {
    expect(
      slotSpeedShortfall(
        slot({
          populated: false,
          sizeBytes: null,
          speedMtps: 3200,
          configuredSpeedMtps: 2666,
        }),
      ),
    ).toBeNull();
  });
});

describe("sensorGroups", () => {
  it("keeps temperatures and fans, groups by chip in first-seen order, temperatures first", () => {
    const fan1 = sensor("nct6798-isa-0290", "fan1", "fan", 820);
    const pkg = sensor("coretemp-isa-0000", "temp1", "temperature", 48, {
      critical: 100,
    });
    const in0 = sensor("nct6798-isa-0290", "in0", "voltage", 1.2);
    const sys = sensor("nct6798-isa-0290", "temp1", "temperature", 36);
    const fan2 = sensor("nct6798-isa-0290", "fan2", "fan", 0);
    const core0 = sensor("coretemp-isa-0000", "temp2", "temperature", 45, {
      critical: 100,
    });
    const pwm = sensor("nct6798-isa-0290", "pwm1", "pwm", 128);
    const cpuTemp = sensor("nct6798-isa-0290", "temp2", "temperature", 41);
    const power = sensor("amdgpu-pci-0300", "power1", "power", 12);
    const energy = sensor("intel-rapl", "energy1", "energy", 1000);

    expect(
      sensorGroups([
        fan1,
        pkg,
        in0,
        sys,
        fan2,
        core0,
        pwm,
        cpuTemp,
        power,
        energy,
      ]),
    ).toEqual([
      { chip: "nct6798-isa-0290", sensors: [sys, cpuTemp, fan1, fan2] },
      { chip: "coretemp-isa-0000", sensors: [pkg, core0] },
    ]);
  });

  it("is empty when no temperature or fan sensors are present", () => {
    expect(
      sensorGroups([
        sensor("nct6798-isa-0290", "in0", "voltage", 1.2),
        sensor("amdgpu-pci-0300", "power1", "power", 12),
      ]),
    ).toEqual([]);
    expect(sensorGroups([])).toEqual([]);
  });
});

describe("temperatureShare", () => {
  it("is the reading as a percentage of the critical limit", () => {
    expect(
      temperatureShare(
        sensor("coretemp", "temp1", "temperature", 50, {
          critical: 100,
          max: 80,
        }),
      ),
    ).toBe(50);
  });

  it("falls back to the max limit", () => {
    expect(
      temperatureShare(
        sensor("nvme", "temp1", "temperature", 60, { critical: null, max: 80 }),
      ),
    ).toBe(75);
  });

  it("clamps into 0–100", () => {
    expect(
      temperatureShare(
        sensor("coretemp", "temp1", "temperature", 120, { critical: 100 }),
      ),
    ).toBe(100);
    expect(
      temperatureShare(
        sensor("acpitz", "temp1", "temperature", -10, { critical: 100 }),
      ),
    ).toBe(0);
  });

  it("is null without a limit", () => {
    expect(
      temperatureShare(sensor("acpitz", "temp1", "temperature", 40)),
    ).toBeNull();
  });

  it("is null when the limit is zero or negative", () => {
    expect(
      temperatureShare(
        sensor("acpitz", "temp1", "temperature", 40, {
          critical: null,
          max: 0,
        }),
      ),
    ).toBeNull();
    expect(
      temperatureShare(
        sensor("acpitz", "temp1", "temperature", 40, { critical: -5 }),
      ),
    ).toBeNull();
  });

  it("uses a zero critical limit as the limit rather than falling through to max", () => {
    expect(
      temperatureShare(
        sensor("acpitz", "temp1", "temperature", 40, { critical: 0, max: 80 }),
      ),
    ).toBeNull();
  });
});
