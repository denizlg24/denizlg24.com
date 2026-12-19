import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ForgeHardwareDisk,
  type ForgeHardwareTool,
  forgeHardwareSnapshotSchema,
} from "@repo/schemas/cloud";

import {
  buildHardwareSnapshot,
  type HardwareFiles,
  type NicReaderOptions,
  parseCollected,
  parseDmidecode,
  parseLspci,
  parseSmartctl,
  parseUps,
  readHardware,
  readHardwareFiles,
  readNics,
  STALE_AFTER_MS,
  toolState,
} from "./hardware";

const FIXTURES = join(import.meta.dir, "fixtures");
const BASE = join(FIXTURES, "hardware");
const UPGRADED = join(FIXTURES, "hardware-upgraded");

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

function fixture(dir: string, name: string): string {
  return readFileSync(join(dir, name), "utf8");
}

function emptyFiles(overrides: Partial<HardwareFiles> = {}): HardwareFiles {
  return {
    collected: null,
    smartctlScan: null,
    smartctl: {},
    dmidecode: null,
    upsc: {},
    lspci: null,
    ...overrides,
  };
}

function collectedJson(
  collectedAt: string,
  tools: Record<string, { present: boolean; exitCode: number | null }> = {},
): string {
  return JSON.stringify({ collectedAt, host: "forge", tools });
}

function scanJson(devices: string[]): string {
  return JSON.stringify({
    smartctl: { exit_status: 0 },
    devices: devices.map((name) => ({ name, type: "sat", protocol: "ATA" })),
  });
}

function byName(tools: ForgeHardwareTool[]): ForgeHardwareTool[] {
  return [...tools].sort((a, b) => a.name.localeCompare(b.name));
}

interface AtaAttribute {
  id: number;
  name: string;
  value: number;
  raw: number;
  whenFailed?: string;
}

function ataAttributes(attributes: AtaAttribute[]) {
  return {
    revision: 10,
    table: attributes.map((a) => ({
      id: a.id,
      name: a.name,
      value: a.value,
      worst: a.value,
      thresh: 0,
      when_failed: a.whenFailed ?? "",
      flags: { value: 50, string: "-O--CK ", prefailure: false },
      raw: { value: a.raw, string: String(a.raw) },
    })),
  };
}

function nvmeLog(overrides: Record<string, number> = {}) {
  return {
    critical_warning: 0,
    temperature: 40,
    available_spare: 100,
    available_spare_threshold: 10,
    percentage_used: 5,
    data_units_read: 1000,
    data_units_written: 2000,
    power_cycles: 10,
    power_on_hours: 100,
    unsafe_shutdowns: 2,
    media_errors: 0,
    ...overrides,
  };
}

const UNAVAILABLE_DISK = (device: string): ForgeHardwareDisk => ({
  device,
  model: null,
  serial: null,
  firmware: null,
  capacityBytes: null,
  kind: "unknown",
  protocol: null,
  rotationRateRpm: null,
  smartAvailable: false,
  smartPassed: null,
  temperatureCelsius: null,
  powerOnHours: null,
  powerCycles: null,
  bytesWritten: null,
  nvme: null,
  ata: null,
  attention: ["SMART data unavailable"],
});

describe("toolState", () => {
  it("reports a tool that is not installed as missing", () => {
    expect(toolState("dmidecode", false, null)).toBe("missing");
    expect(toolState("smartctl-sda", false, null)).toBe("missing");
  });

  it("reports exit 0 as ok", () => {
    expect(toolState("dmidecode", true, 0)).toBe("ok");
  });

  it("reports a present tool with no exit code as ok", () => {
    expect(toolState("lspci", true, null)).toBe("ok");
  });

  it("reports any non-zero exit of an ordinary tool as failed", () => {
    expect(toolState("dmidecode", true, 1)).toBe("failed");
    expect(toolState("lspci", true, 4)).toBe("failed");
    expect(toolState("upsc-list", true, 124)).toBe("failed");
  });

  it("treats smartctl finding bits (above bit 1) on a device as ok", () => {
    expect(toolState("smartctl-sda", true, 4)).toBe("ok");
    expect(toolState("smartctl-sda", true, 8)).toBe("ok");
    expect(toolState("smartctl-sda", true, 64)).toBe("ok");
    expect(toolState("smartctl-nvme0", true, 4 | 64)).toBe("ok");
  });

  it("treats smartctl command-line or open failures (bits 0 and 1) as failed", () => {
    expect(toolState("smartctl-sda", true, 1)).toBe("failed");
    expect(toolState("smartctl-sda", true, 2)).toBe("failed");
    expect(toolState("smartctl-sda", true, 2 | 4)).toBe("failed");
  });

  it("treats a timed-out smartctl device run (124) as failed even though 124 & 3 is 0", () => {
    expect(124 & 3).toBe(0);
    expect(toolState("smartctl-sdb", true, 124)).toBe("failed");
  });
});

describe("parseCollected", () => {
  it("reads collectedAt and every tool with its state", () => {
    const parsed = parseCollected(fixture(BASE, "collected.json"));
    expect(Date.parse(parsed.collectedAt ?? "")).toBe(
      Date.parse("2026-12-18T12:00:00Z"),
    );
    expect(byName(parsed.tools)).toEqual(
      byName([
        { name: "smartctl-scan", state: "ok", exitCode: 0 },
        { name: "dmidecode", state: "ok", exitCode: 0 },
        { name: "upsc-list", state: "missing", exitCode: null },
        { name: "lspci", state: "ok", exitCode: 0 },
        { name: "smartctl-sda", state: "ok", exitCode: 0 },
        { name: "smartctl-sdb", state: "ok", exitCode: 0 },
        { name: "smartctl-sdc", state: "ok", exitCode: 0 },
        { name: "smartctl-nvme0", state: "ok", exitCode: 0 },
      ]),
    );
  });

  it("applies the smartctl exit-bit rule per device tool", () => {
    const parsed = parseCollected(
      collectedJson("2026-12-18T12:00:00Z", {
        "smartctl-sda": { present: true, exitCode: 4 },
        "smartctl-sdb": { present: true, exitCode: 2 },
        dmidecode: { present: true, exitCode: 4 },
      }),
    );
    const states = Object.fromEntries(
      parsed.tools.map((t) => [t.name, t.state]),
    );
    expect(states).toEqual({
      "smartctl-sda": "ok",
      "smartctl-sdb": "failed",
      dmidecode: "failed",
    });
  });

  it("returns no time and no tools when there is no file", () => {
    expect(parseCollected(null)).toEqual({ collectedAt: null, tools: [] });
  });

  it("returns no time and no tools when the file is not JSON", () => {
    expect(parseCollected("{ not json")).toEqual({
      collectedAt: null,
      tools: [],
    });
  });
});

describe("staleness", () => {
  const collectedAt = "2026-12-18T12:00:00Z";
  const at = (ms: number) => new Date(Date.parse(collectedAt) + ms);

  it("uses a 30 minute window by default", () => {
    expect(STALE_AFTER_MS).toBe(30 * 60 * 1000);
  });

  it("flags a snapshot with no collector output as stale with the collector reason", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles(),
      nics: [],
      now: at(0),
    });
    expect(snapshot.collectedAt).toBeNull();
    expect(snapshot.tools).toEqual([]);
    expect(snapshot.stale.stale).toBe(true);
    expect(snapshot.stale.reason).toBe(
      "The hardware collector has not produced output",
    );
  });

  it("flags an unreadable collected.json the same way as a missing one", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ collected: "garbage" }),
      nics: [],
      now: at(0),
    });
    expect(snapshot.collectedAt).toBeNull();
    expect(snapshot.stale.stale).toBe(true);
    expect(snapshot.stale.reason).toBe(
      "The hardware collector has not produced output",
    );
  });

  it("is fresh at exactly 30 minutes", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(30 * 60 * 1000),
    });
    expect(snapshot.stale.stale).toBe(false);
    expect(snapshot.stale.ageSeconds).toBe(1800);
  });

  it("is stale past 30 minutes, naming the age in minutes", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(31 * 60 * 1000),
    });
    expect(snapshot.stale).toEqual({
      stale: true,
      ageSeconds: 31 * 60,
      reason: "Last collected 31 minutes ago",
    });
  });

  it("rounds the age to whole seconds", () => {
    const up = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(90_600),
    });
    expect(up.stale.ageSeconds).toBe(91);
    const down = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(90_400),
    });
    expect(down.stale.ageSeconds).toBe(90);
  });

  it("clamps the age at zero when the collector clock is ahead", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(-5 * 60 * 1000),
    });
    expect(snapshot.stale.ageSeconds).toBe(0);
    expect(snapshot.stale.stale).toBe(false);
  });

  it("honours a custom stale window", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ collected: collectedJson(collectedAt) }),
      nics: [],
      now: at(6 * 60 * 1000),
      staleAfterMs: 5 * 60 * 1000,
    });
    expect(snapshot.stale.stale).toBe(true);
    expect(snapshot.stale.reason).toBe("Last collected 6 minutes ago");
  });
});

describe("parseSmartctl on the fixture disks", () => {
  it("reads a SATA SSD with its wear attribute", () => {
    expect(
      parseSmartctl(fixture(BASE, "smartctl-sda.json"), "/dev/sda"),
    ).toMatchObject({
      device: "/dev/sda",
      model: "TOSHIBA-TR200",
      serial: "88GB52Y2KR2G",
      firmware: "SBFA12.2",
      capacityBytes: 240_057_409_536,
      kind: "ssd",
      rotationRateRpm: null,
      smartAvailable: true,
      smartPassed: true,
      temperatureCelsius: 31,
      powerOnHours: 29_140,
      powerCycles: 412,
      bytesWritten: null,
      nvme: null,
      ata: {
        reallocatedSectors: 0,
        pendingSectors: null,
        uncorrectableSectors: null,
        lifeRemainingPercent: 100,
      },
      attention: [],
    });
  });

  it("reads a spinning disk and flags its reallocated sectors", () => {
    expect(
      parseSmartctl(fixture(BASE, "smartctl-sdb.json"), "/dev/sdb"),
    ).toMatchObject({
      device: "/dev/sdb",
      model: "ST1000DM010-2EP102",
      serial: "Z9A3K2JD",
      firmware: "CC43",
      capacityBytes: 1_000_204_886_016,
      kind: "hdd",
      rotationRateRpm: 7200,
      smartAvailable: true,
      smartPassed: true,
      temperatureCelsius: 36,
      powerOnHours: 41_377,
      powerCycles: 1294,
      bytesWritten: null,
      nvme: null,
      ata: {
        reallocatedSectors: 8,
        pendingSectors: 0,
        uncorrectableSectors: 0,
        lifeRemainingPercent: null,
      },
      attention: ["8 reallocated sectors"],
    });
  });

  it("reads a healthy SMR drive with no attention", () => {
    expect(
      parseSmartctl(fixture(BASE, "smartctl-sdc.json"), "/dev/sdc"),
    ).toMatchObject({
      model: "ST8000DM004-2CX188",
      capacityBytes: 8_001_563_222_016,
      kind: "hdd",
      rotationRateRpm: 5425,
      ata: {
        reallocatedSectors: 0,
        pendingSectors: 0,
        uncorrectableSectors: 0,
        lifeRemainingPercent: null,
      },
      attention: [],
    });
  });

  it("reads an NVMe drive with its health log and data written", () => {
    expect(
      parseSmartctl(fixture(BASE, "smartctl-nvme0.json"), "/dev/nvme0"),
    ).toMatchObject({
      device: "/dev/nvme0",
      model: "Samsung SSD 970 EVO Plus 1TB",
      serial: "S4EWNX0M512345A",
      firmware: "4B2QEXM7",
      capacityBytes: 1_000_204_886_016,
      kind: "nvme",
      rotationRateRpm: null,
      smartAvailable: true,
      smartPassed: true,
      temperatureCelsius: 38,
      powerOnHours: 21_873,
      powerCycles: 654,
      bytesWritten: 38_219_044 * 512_000,
      nvme: {
        percentageUsed: 7,
        availableSparePercent: 100,
        availableSpareThresholdPercent: 10,
        mediaErrors: 0,
        unsafeShutdowns: 41,
        criticalWarning: 0,
      },
      ata: null,
      attention: [],
    });
  });
});

describe("parseSmartctl when SMART is unreadable", () => {
  it("returns only the device when there is no output", () => {
    expect(parseSmartctl(null, "/dev/sdz")).toEqual(
      UNAVAILABLE_DISK("/dev/sdz"),
    );
  });

  it("returns only the device when the output is not JSON", () => {
    expect(parseSmartctl("smartctl: open failed", "/dev/sdz")).toEqual(
      UNAVAILABLE_DISK("/dev/sdz"),
    );
  });

  it("treats exit bit 1 (device open failed) as unreadable", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 2 },
        device: { name: "/dev/sdz", protocol: "ATA" },
      }),
      "/dev/sdz",
    );
    expect(disk.device).toBe("/dev/sdz");
    expect(disk.smartAvailable).toBe(false);
    expect(disk.smartPassed).toBeNull();
    expect(disk.attention).toEqual(["SMART data unavailable"]);
  });

  it("treats exit bit 0 (command line error) as unreadable", () => {
    const disk = parseSmartctl(
      JSON.stringify({ smartctl: { exit_status: 1 } }),
      "/dev/sdz",
    );
    expect(disk.smartAvailable).toBe(false);
    expect(disk.attention).toEqual(["SMART data unavailable"]);
  });

  it("keeps a disk readable when only finding bits are set", () => {
    const raw = JSON.parse(fixture(BASE, "smartctl-sdc.json"));
    raw.smartctl.exit_status = 64;
    const disk = parseSmartctl(JSON.stringify(raw), "/dev/sdc");
    expect(disk.smartAvailable).toBe(true);
    expect(disk.smartPassed).toBe(true);
    expect(disk.attention).toEqual([]);
  });
});

describe("parseSmartctl field fallbacks", () => {
  function nvmeDisk(extra: Record<string, unknown>): string {
    return JSON.stringify({
      smartctl: { exit_status: 0 },
      device: { name: "/dev/nvme0", type: "nvme", protocol: "NVMe" },
      model_name: "Test NVMe",
      serial_number: "NV1",
      firmware_version: "F1",
      smart_status: { passed: true },
      ...extra,
    });
  }

  it("takes capacity from nvme_total_capacity when user_capacity is absent", () => {
    const disk = parseSmartctl(
      nvmeDisk({ nvme_total_capacity: 500_107_862_016 }),
      "/dev/nvme0",
    );
    expect(disk.capacityBytes).toBe(500_107_862_016);
  });

  it("takes capacity from the first namespace when neither total is present", () => {
    const disk = parseSmartctl(
      nvmeDisk({
        nvme_namespaces: [
          {
            id: 1,
            size: { blocks: 976_773_168, bytes: 500_107_862_016 },
            capacity: { blocks: 976_773_168, bytes: 500_107_862_016 },
          },
          {
            id: 2,
            capacity: { blocks: 10, bytes: 5120 },
          },
        ],
      }),
      "/dev/nvme0",
    );
    expect(disk.capacityBytes).toBe(500_107_862_016);
  });

  it("prefers user_capacity over the NVMe totals", () => {
    const disk = parseSmartctl(
      nvmeDisk({
        user_capacity: { blocks: 2, bytes: 1024 },
        nvme_total_capacity: 2048,
      }),
      "/dev/nvme0",
    );
    expect(disk.capacityBytes).toBe(1024);
  });

  it("falls back to the NVMe log for temperature, hours and cycles", () => {
    const disk = parseSmartctl(
      nvmeDisk({
        nvme_smart_health_information_log: nvmeLog({
          temperature: 44,
          power_on_hours: 1234,
          power_cycles: 56,
          data_units_written: 3,
        }),
      }),
      "/dev/nvme0",
    );
    expect(disk.temperatureCelsius).toBe(44);
    expect(disk.powerOnHours).toBe(1234);
    expect(disk.powerCycles).toBe(56);
    expect(disk.bytesWritten).toBe(3 * 512_000);
  });

  it("prefers the top-level readings over the NVMe log", () => {
    const disk = parseSmartctl(
      nvmeDisk({
        temperature: { current: 39 },
        power_on_time: { hours: 999 },
        power_cycle_count: 77,
        nvme_smart_health_information_log: nvmeLog({
          temperature: 44,
          power_on_hours: 1234,
          power_cycles: 56,
        }),
      }),
      "/dev/nvme0",
    );
    expect(disk.temperatureCelsius).toBe(39);
    expect(disk.powerOnHours).toBe(999);
    expect(disk.powerCycles).toBe(77);
  });

  it("calls a disk NVMe by protocol even without a health log, and gives it no nvme block", () => {
    const disk = parseSmartctl(nvmeDisk({}), "/dev/nvme0");
    expect(disk.kind).toBe("nvme");
    expect(disk.nvme).toBeNull();
    expect(disk.bytesWritten).toBeNull();
  });

  it("calls a disk NVMe when it has a health log even if the protocol is unlabelled", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sdx", protocol: "SCSI" },
        smart_status: { passed: true },
        nvme_smart_health_information_log: nvmeLog(),
      }),
      "/dev/sdx",
    );
    expect(disk.kind).toBe("nvme");
  });

  it("calls a disk with no rotation rate and no NVMe signs unknown", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sdx", protocol: "SCSI" },
        model_name: "USB bridge",
        smart_status: { passed: true },
      }),
      "/dev/sdx",
    );
    expect(disk.kind).toBe("unknown");
    expect(disk.rotationRateRpm).toBeNull();
    expect(disk.ata).toBeNull();
    expect(disk.nvme).toBeNull();
  });

  it("treats readable output with no verdict, no NVMe log and no attribute table as unavailable", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sdx", protocol: "ATA" },
        model_name: "USB bridge",
        rotation_rate: 0,
      }),
      "/dev/sdx",
    );
    expect(disk.smartAvailable).toBe(false);
    expect(disk.smartPassed).toBeNull();
    expect(disk.attention).toEqual(["SMART data unavailable"]);
  });

  it("counts an ATA attribute table alone as SMART available, with no verdict", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sdx", protocol: "ATA" },
        rotation_rate: 7200,
        ata_smart_attributes: ataAttributes([
          { id: 5, name: "Reallocated_Sector_Ct", value: 100, raw: 0 },
        ]),
      }),
      "/dev/sdx",
    );
    expect(disk.smartAvailable).toBe(true);
    expect(disk.smartPassed).toBeNull();
    expect(disk.attention).toEqual([]);
  });

  it("counts an NVMe health log alone as SMART available, with no verdict", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/nvme0", protocol: "NVMe" },
        nvme_smart_health_information_log: nvmeLog(),
      }),
      "/dev/nvme0",
    );
    expect(disk.smartAvailable).toBe(true);
    expect(disk.smartPassed).toBeNull();
    expect(disk.attention).toEqual([]);
  });

  it("counts a SMART verdict alone as SMART available", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sdx", protocol: "SCSI" },
        smart_status: { passed: true },
      }),
      "/dev/sdx",
    );
    expect(disk.smartAvailable).toBe(true);
    expect(disk.smartPassed).toBe(true);
  });

  it("reads the first wear attribute as remaining life", () => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sda", protocol: "ATA" },
        rotation_rate: 0,
        smart_status: { passed: true },
        ata_smart_attributes: ataAttributes([
          { id: 9, name: "Power_On_Hours", value: 99, raw: 100 },
          { id: 233, name: "Media_Wearout_Indicator", value: 42, raw: 0 },
          { id: 231, name: "SSD_Life_Left", value: 90, raw: 0 },
        ]),
      }),
      "/dev/sda",
    );
    expect(disk.ata?.lifeRemainingPercent).toBe(42);
  });

  it.each([
    ["SSD_Life_Left", 202],
    ["Media_Wearout_Indicator", 233],
    ["Wear_Leveling_Count", 177],
    ["Percent_Lifetime_Remain", 202],
  ])("recognises %s as a wear attribute", (name, id) => {
    const disk = parseSmartctl(
      JSON.stringify({
        smartctl: { exit_status: 0 },
        device: { name: "/dev/sda", protocol: "ATA" },
        rotation_rate: 0,
        smart_status: { passed: true },
        ata_smart_attributes: ataAttributes([{ id, name, value: 63, raw: 0 }]),
      }),
      "/dev/sda",
    );
    expect(disk.ata?.lifeRemainingPercent).toBe(63);
  });
});

describe("parseSmartctl attention", () => {
  function nvmeWith(
    log: Record<string, number>,
    extra: Record<string, unknown> = {},
  ) {
    return JSON.stringify({
      smartctl: { exit_status: 0 },
      device: { name: "/dev/nvme0", protocol: "NVMe" },
      smart_status: { passed: true },
      nvme_smart_health_information_log: nvmeLog(log),
      ...extra,
    });
  }

  function ataWith(
    rotation: number,
    attributes: AtaAttribute[],
    extra: Record<string, unknown> = {},
  ) {
    return JSON.stringify({
      smartctl: { exit_status: 0 },
      device: { name: "/dev/sda", protocol: "ATA" },
      rotation_rate: rotation,
      smart_status: { passed: true },
      ata_smart_attributes: ataAttributes(attributes),
      ...extra,
    });
  }

  it("lists every NVMe problem in the specified order", () => {
    const disk = parseSmartctl(
      nvmeWith(
        {
          critical_warning: 4,
          percentage_used: 85,
          available_spare: 5,
          available_spare_threshold: 10,
          media_errors: 3,
          temperature: 72,
        },
        { smart_status: { passed: false } },
      ),
      "/dev/nvme0",
    );
    expect(disk.smartPassed).toBe(false);
    expect(disk.attention).toEqual([
      "SMART overall health assessment failed",
      "NVMe critical warning (0x04)",
      "NVMe wear at 85%",
      "NVMe available spare 5% below threshold 10%",
      "3 NVMe media errors",
      "Temperature 72°C",
    ]);
  });

  it("flags NVMe wear from 80% used, not below", () => {
    expect(
      parseSmartctl(nvmeWith({ percentage_used: 80 }), "/dev/nvme0").attention,
    ).toEqual(["NVMe wear at 80%"]);
    expect(
      parseSmartctl(nvmeWith({ percentage_used: 79 }), "/dev/nvme0").attention,
    ).toEqual([]);
  });

  it("does not flag spare that sits exactly at its threshold", () => {
    expect(
      parseSmartctl(
        nvmeWith({ available_spare: 10, available_spare_threshold: 10 }),
        "/dev/nvme0",
      ).attention,
    ).toEqual([]);
  });

  it("flags an NVMe drive at 70°C but not at 69°C", () => {
    expect(
      parseSmartctl(nvmeWith({ temperature: 70 }), "/dev/nvme0").attention,
    ).toEqual(["Temperature 70°C"]);
    expect(
      parseSmartctl(nvmeWith({ temperature: 69 }), "/dev/nvme0").attention,
    ).toEqual([]);
  });

  it("lists every ATA problem in the specified order", () => {
    const disk = parseSmartctl(
      ataWith(
        0,
        [
          {
            id: 5,
            name: "Reallocated_Sector_Ct",
            value: 3,
            raw: 12,
            whenFailed: "FAILING_NOW",
          },
          { id: 197, name: "Current_Pending_Sector", value: 100, raw: 3 },
          { id: 198, name: "Offline_Uncorrectable", value: 100, raw: 2 },
          { id: 231, name: "SSD_Life_Left", value: 15, raw: 0 },
          {
            id: 184,
            name: "End-to-End_Error",
            value: 1,
            raw: 9,
            whenFailed: "In_the_past",
          },
        ],
        { smart_status: { passed: false }, temperature: { current: 71 } },
      ),
      "/dev/sda",
    );
    expect(disk.ata).toEqual({
      reallocatedSectors: 12,
      pendingSectors: 3,
      uncorrectableSectors: 2,
      lifeRemainingPercent: 15,
    });
    expect(disk.attention).toEqual([
      "SMART overall health assessment failed",
      "12 reallocated sectors",
      "3 pending sectors",
      "2 uncorrectable sectors",
      "SSD life remaining 15%",
      "Reallocated_Sector_Ct failing (FAILING_NOW)",
      "End-to-End_Error failing (In_the_past)",
      "Temperature 71°C",
    ]);
  });

  it("flags SSD life at 20% but not 21%", () => {
    expect(
      parseSmartctl(
        ataWith(0, [{ id: 231, name: "SSD_Life_Left", value: 20, raw: 0 }]),
        "/dev/sda",
      ).attention,
    ).toEqual(["SSD life remaining 20%"]);
    expect(
      parseSmartctl(
        ataWith(0, [{ id: 231, name: "SSD_Life_Left", value: 21, raw: 0 }]),
        "/dev/sda",
      ).attention,
    ).toEqual([]);
  });

  it("flags a spinning disk from 55°C", () => {
    expect(
      parseSmartctl(
        ataWith(7200, [], { temperature: { current: 55 } }),
        "/dev/sda",
      ).attention,
    ).toEqual(["Temperature 55°C"]);
    expect(
      parseSmartctl(
        ataWith(7200, [], { temperature: { current: 54 } }),
        "/dev/sda",
      ).attention,
    ).toEqual([]);
  });

  it("lets a SATA SSD run to 70°C before flagging it", () => {
    expect(
      parseSmartctl(
        ataWith(0, [], { temperature: { current: 60 } }),
        "/dev/sda",
      ).attention,
    ).toEqual([]);
    expect(
      parseSmartctl(
        ataWith(0, [], { temperature: { current: 70 } }),
        "/dev/sda",
      ).attention,
    ).toEqual(["Temperature 70°C"]);
  });

  it("uses the 70°C threshold for a disk of unknown kind", () => {
    const raw = JSON.stringify({
      smartctl: { exit_status: 0 },
      device: { name: "/dev/sdx", protocol: "SCSI" },
      smart_status: { passed: true },
      temperature: { current: 60 },
    });
    expect(parseSmartctl(raw, "/dev/sdx").attention).toEqual([]);
  });

  it("reads absent sector attributes as null, not zero", () => {
    const disk = parseSmartctl(
      ataWith(7200, [{ id: 9, name: "Power_On_Hours", value: 99, raw: 10 }]),
      "/dev/sda",
    );
    expect(disk.ata).toEqual({
      reallocatedSectors: null,
      pendingSectors: null,
      uncorrectableSectors: null,
      lifeRemainingPercent: null,
    });
  });
});

describe("disks in a snapshot", () => {
  const sda = fixture(BASE, "smartctl-sda.json");
  const nvme1 = fixture(UPGRADED, "smartctl-nvme1.json");

  it("lists scanned devices, adds unscanned device files, and sorts by device", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({
        smartctlScan: scanJson(["/dev/sda", "/dev/sdb"]),
        smartctl: { sda, nvme1 },
      }),
      nics: [],
      now: new Date("2026-12-18T12:00:00Z"),
    });
    expect(snapshot.disks.map((d) => d.device)).toEqual([
      "/dev/nvme1",
      "/dev/sda",
      "/dev/sdb",
    ]);
    const sdb = snapshot.disks.find((d) => d.device === "/dev/sdb");
    expect(sdb).toEqual(UNAVAILABLE_DISK("/dev/sdb"));
    expect(snapshot.disks.find((d) => d.device === "/dev/nvme1")?.serial).toBe(
      "50026B7685C0D2F1",
    );
  });

  it("sorts device numbers naturally", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({
        smartctlScan: scanJson([
          "/dev/sdb",
          "/dev/nvme10",
          "/dev/sda",
          "/dev/nvme2",
          "/dev/sdaa",
        ]),
      }),
      nics: [],
      now: new Date("2026-12-18T12:00:00Z"),
    });
    expect(snapshot.disks.map((d) => d.device)).toEqual([
      "/dev/nvme2",
      "/dev/nvme10",
      "/dev/sda",
      "/dev/sdaa",
      "/dev/sdb",
    ]);
  });

  it("finds a nested device's file by replacing slashes with underscores", () => {
    const raw = JSON.parse(sda);
    raw.device.name = "/dev/disk/by-id/ata-TOSHIBA";
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({
        smartctlScan: scanJson(["/dev/disk/by-id/ata-TOSHIBA"]),
        smartctl: { "disk_by-id_ata-TOSHIBA": JSON.stringify(raw) },
      }),
      nics: [],
      now: new Date("2026-12-18T12:00:00Z"),
    });
    expect(snapshot.disks).toHaveLength(1);
    expect(snapshot.disks[0]?.device).toBe("/dev/disk/by-id/ata-TOSHIBA");
    expect(snapshot.disks[0]?.smartAvailable).toBe(true);
    expect(snapshot.disks[0]?.model).toBe("TOSHIBA-TR200");
  });

  it("marks a scanned device whose file is not JSON as unavailable", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({
        smartctlScan: scanJson(["/dev/sda"]),
        smartctl: { sda: "Smartctl open device: /dev/sda failed" },
      }),
      nics: [],
      now: new Date("2026-12-18T12:00:00Z"),
    });
    expect(snapshot.disks).toEqual([UNAVAILABLE_DISK("/dev/sda")]);
  });

  it("still lists device files when the scan is missing", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({ smartctl: { sda } }),
      nics: [],
      now: new Date("2026-12-18T12:00:00Z"),
    });
    expect(snapshot.disks.map((d) => d.device)).toEqual(["/dev/sda"]);
  });
});

describe("parseDmidecode on the fixture host", () => {
  const base = parseDmidecode(fixture(BASE, "dmidecode.txt"));

  it("reads the BIOS with its release date verbatim", () => {
    expect(base.bios).toEqual({
      vendor: "American Megatrends Inc.",
      version: "1.D0",
      releaseDate: "10/11/2018",
    });
  });

  it("reads the board", () => {
    expect(base.board).toEqual({
      manufacturer: "Micro-Star International Co., Ltd.",
      productName: "Z370 GAMING PLUS (MS-7B61)",
      version: "1.0",
      serial: "07B6112_L21E8601190",
    });
  });

  it("reads the CPU identity", () => {
    expect(base.cpu).toMatchObject({
      socket: "U3E1",
      manufacturer: "Intel(R) Corporation",
      model: "Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz",
      cores: 6,
      threads: 12,
    });
  });

  it("reads the CPU clock speeds", () => {
    expect(base.cpu).toMatchObject({
      maxSpeedMhz: 8300,
      currentSpeedMhz: 3700,
    });
  });

  it("lists every slot, populated or not, in board order", () => {
    expect(base.memory.slots.map((s) => [s.locator, s.populated])).toEqual([
      ["DIMM_A1", false],
      ["DIMM_A2", true],
      ["DIMM_B1", false],
      ["DIMM_B2", true],
    ]);
  });

  it("reads an empty slot with every placeholder as null", () => {
    expect(base.memory.slots[0]).toEqual({
      locator: "DIMM_A1",
      bankLocator: "BANK 0",
      populated: false,
      sizeBytes: null,
      type: null,
      formFactor: null,
      speedMtps: null,
      configuredSpeedMtps: null,
      manufacturer: null,
      partNumber: null,
      serial: null,
      rank: null,
    });
  });

  it("reads a populated DIMM", () => {
    expect(base.memory.slots[1]).toEqual({
      locator: "DIMM_A2",
      bankLocator: "BANK 1",
      populated: true,
      sizeBytes: 16 * GiB,
      type: "DDR4",
      formFactor: "DIMM",
      speedMtps: 3200,
      configuredSpeedMtps: 2666,
      manufacturer: "Crucial Technology",
      partNumber: "BLS16G4D32AESB.M16FE",
      serial: "8A1C0E3B",
      rank: 2,
    });
  });

  it("totals the installed memory and the board's maximum", () => {
    expect(base.memory.totalBytes).toBe(32 * GiB);
    expect(base.memory.maxCapacityBytes).toBe(64 * GiB);
  });

  it("flags each DIMM running below its rated speed", () => {
    expect(base.memory.attention).toEqual([
      "DIMM_A2 runs at 2666 MT/s, rated 3200 MT/s",
      "DIMM_B2 runs at 2666 MT/s, rated 3200 MT/s",
    ]);
  });

  it("reads the upgraded host: four DIMMs at rated speed and the new BIOS", () => {
    const upgraded = parseDmidecode(fixture(UPGRADED, "dmidecode.txt"));
    expect(upgraded.memory.totalBytes).toBe(64 * GiB);
    expect(upgraded.memory.slots.every((s) => s.populated)).toBe(true);
    expect(upgraded.memory.slots.map((s) => s.configuredSpeedMtps)).toEqual([
      3200, 3200, 3200, 3200,
    ]);
    expect(upgraded.memory.attention).toEqual([]);
    expect(upgraded.bios?.version).toBe("1.F0");
  });
});

describe("parseDmidecode inline", () => {
  function memoryDevice(fields: Record<string, string>): string {
    return [
      "Handle 0x0040, DMI type 17, 40 bytes",
      "Memory Device",
      ...Object.entries(fields).map(([k, v]) => `\t${k}: ${v}`),
      "",
    ].join("\n");
  }

  function boardWithSerial(serial: string): string {
    return [
      "Handle 0x0002, DMI type 2, 15 bytes",
      "Base Board Information",
      "\tManufacturer: ASUSTeK COMPUTER INC.",
      "\tProduct Name: PRIME B450M-A",
      "\tVersion: Rev X.0x",
      `\tSerial Number: ${serial}`,
      "",
    ].join("\n");
  }

  it("returns nothing for missing output", () => {
    const parsed = parseDmidecode(null);
    expect(parsed.board).toBeNull();
    expect(parsed.bios).toBeNull();
    expect(parsed.cpu).toBeNull();
    expect(parsed.memory.slots).toEqual([]);
    expect(parsed.memory.totalBytes).toBe(0);
    expect(parsed.memory.attention).toEqual([]);
  });

  it.each([
    "Not Specified",
    "Unknown",
    "Undefined",
    "To Be Filled By O.E.M.",
    "Default string",
    "None",
    "N/A",
    "Not Provided",
    "Not Present",
    "No DIMM",
    "[Empty]",
    "-",
    "0",
    "00000000",
    "000000000000",
  ])("reads the placeholder %p as null", (placeholder) => {
    expect(
      parseDmidecode(boardWithSerial(placeholder)).board?.serial,
    ).toBeNull();
  });

  it("keeps a serial that merely contains zeros", () => {
    expect(parseDmidecode(boardWithSerial("000A0000")).board?.serial).toBe(
      "000A0000",
    );
  });

  it("reads sizes in kB, MB, GB and TB as binary units", () => {
    const parsed = parseDmidecode(
      [
        memoryDevice({ Size: "512 kB", Locator: "S0" }),
        memoryDevice({ Size: "8192 MB", Locator: "S1" }),
        memoryDevice({ Size: "4 GB", Locator: "S2" }),
        memoryDevice({ Size: "1 TB", Locator: "S3" }),
      ].join("\n"),
    );
    expect(parsed.memory.slots.map((s) => s.sizeBytes)).toEqual([
      512 * 1024,
      8192 * MiB,
      4 * GiB,
      1024 * GiB,
    ]);
    expect(parsed.memory.totalBytes).toBe(
      512 * 1024 + 8192 * MiB + 4 * GiB + 1024 * GiB,
    );
    expect(parsed.memory.slots.every((s) => s.populated)).toBe(true);
  });

  it("does not count a slot whose size is not a number with a unit", () => {
    const parsed = parseDmidecode(
      [
        memoryDevice({ Size: "No Module Installed", Locator: "S0" }),
        memoryDevice({ Size: "Unknown", Locator: "S1" }),
        memoryDevice({ Size: "8 GB", Locator: "S2" }),
      ].join("\n"),
    );
    expect(parsed.memory.slots.map((s) => [s.locator, s.populated])).toEqual([
      ["S0", false],
      ["S1", false],
      ["S2", true],
    ]);
    expect(parsed.memory.totalBytes).toBe(8 * GiB);
  });

  it("reads MHz speeds and the older Configured Clock Speed label", () => {
    const parsed = parseDmidecode(
      memoryDevice({
        Size: "8 GB",
        Locator: "ChannelA-DIMM0",
        Speed: "2400 MHz",
        "Configured Clock Speed": "2133 MHz",
      }),
    );
    expect(parsed.memory.slots[0]).toMatchObject({
      speedMtps: 2400,
      configuredSpeedMtps: 2133,
    });
    expect(parsed.memory.attention).toEqual([
      "ChannelA-DIMM0 runs at 2133 MT/s, rated 2400 MT/s",
    ]);
  });

  it("does not flag a DIMM running at its rated speed", () => {
    const parsed = parseDmidecode(
      memoryDevice({
        Size: "8 GB",
        Locator: "S0",
        Speed: "3200 MT/s",
        "Configured Memory Speed": "3200 MT/s",
      }),
    );
    expect(parsed.memory.attention).toEqual([]);
  });

  it("sums maximum capacity over system memory arrays only", () => {
    const array = (use: string, max: string) =>
      [
        "Handle 0x0007, DMI type 16, 23 bytes",
        "Physical Memory Array",
        "\tLocation: System Board Or Motherboard",
        `\tUse: ${use}`,
        `\tMaximum Capacity: ${max}`,
        "",
      ].join("\n");
    const parsed = parseDmidecode(
      [
        array("System Memory", "32 GB"),
        array("Video Memory", "8 GB"),
        array("System Memory", "32 GB"),
      ].join("\n"),
    );
    expect(parsed.memory.maxCapacityBytes).toBe(64 * GiB);
  });

  it("takes the CPU from the first populated socket", () => {
    const processor = (socket: string, status: string, version: string) =>
      [
        "Handle 0x0004, DMI type 4, 48 bytes",
        "Processor Information",
        `\tSocket Designation: ${socket}`,
        "\tManufacturer: Intel",
        `\tVersion: ${version}`,
        `\tStatus: ${status}`,
        "\tCore Count: 8",
        "\tThread Count: 16",
        "",
      ].join("\n");
    const parsed = parseDmidecode(
      [
        processor("CPU0", "Unpopulated", "Not Specified"),
        processor("CPU1", "Populated, Enabled", "Xeon Gold 6230"),
        processor("CPU2", "Populated, Idle", "Xeon Gold 6240"),
      ].join("\n"),
    );
    expect(parsed.cpu).toMatchObject({
      socket: "CPU1",
      model: "Xeon Gold 6230",
      cores: 8,
      threads: 16,
    });
  });
});

describe("parseUps", () => {
  const healthy = [
    "battery.charge: 100",
    "battery.runtime: 1830",
    "device.mfr: CPS",
    "device.model: CP1500EPFCLCD",
    "device.serial: CTHJV2000123",
    "ups.load: 23",
    "ups.mfr: CPS",
    "ups.model: CP1500EPFCLCD",
    "ups.serial: CTHJV2000123",
    "ups.status: OL",
    "",
  ].join("\n");

  it("reads a healthy UPS on mains", () => {
    expect(parseUps("cyberpower", healthy)).toEqual({
      name: "cyberpower",
      manufacturer: "CPS",
      model: "CP1500EPFCLCD",
      serial: "CTHJV2000123",
      status: ["OL"],
      onBattery: false,
      chargePercent: 100,
      runtimeSeconds: 1830,
      loadPercent: 23,
      attention: [],
    });
  });

  it("prefers ups.* identity and falls back to device.*", () => {
    const parsed = parseUps(
      "eaton",
      [
        "device.mfr: EATON",
        "device.model: 5E 850i",
        "device.serial: G1234",
        "ups.model: 5E850I",
        "ups.status: OL CHRG",
      ].join("\n"),
    );
    expect(parsed).toMatchObject({
      manufacturer: "EATON",
      model: "5E850I",
      serial: "G1234",
      status: ["OL", "CHRG"],
      onBattery: false,
    });
  });

  it("flags running on a low battery", () => {
    const parsed = parseUps(
      "ups",
      ["battery.charge: 9", "ups.status: OB LB"].join("\n"),
    );
    expect(parsed?.onBattery).toBe(true);
    expect(parsed?.chargePercent).toBe(9);
    expect(parsed?.attention).toEqual(["Running on battery", "Battery low"]);
  });

  it.each([
    ["RB", "Battery needs replacing"],
    ["OVER", "Overloaded"],
    ["ALARM", "UPS alarm"],
    ["FSD", "Forced shutdown in progress"],
  ])("flags %s as %p", (token, message) => {
    const parsed = parseUps("ups", `ups.status: OL ${token}`);
    expect(parsed?.onBattery).toBe(false);
    expect(parsed?.attention).toEqual([message]);
  });

  it("accepts a UPS that reports a charge but no status", () => {
    const parsed = parseUps("ups", "battery.charge: 87\n");
    expect(parsed).not.toBeNull();
    expect(parsed?.status).toEqual([]);
    expect(parsed?.chargePercent).toBe(87);
  });

  it("skips output with neither a status nor a charge", () => {
    expect(
      parseUps(
        "ups",
        "Init SSL without certificate database\ndevice.mfr: CPS\n",
      ),
    ).toBeNull();
    expect(parseUps("ups", "")).toBeNull();
  });
});

describe("parseLspci", () => {
  it("keeps only the display controller from the fixture host", () => {
    const gpus = parseLspci(fixture(BASE, "lspci.txt"));
    expect(gpus).toHaveLength(1);
    expect(gpus[0]).toMatchObject({
      slot: "00:02.0",
      vendor: "Intel Corporation",
      model: "CoffeeLake-S GT2 [UHD Graphics 630]",
    });
  });

  it("keeps VGA, 3D and display controllers and nothing else", () => {
    const gpus = parseLspci(
      [
        '00:02.0 "VGA compatible controller" "Intel Corporation" "UHD Graphics 630" -r00 "" ""',
        '01:00.0 "3D controller" "NVIDIA Corporation" "GA107GLM [RTX A2000 Mobile]" -ra1 "" ""',
        '02:00.0 "Display controller" "Advanced Micro Devices, Inc. [AMD/ATI]" "Raphael" -rc1 "" ""',
        '02:00.1 "Audio device" "Advanced Micro Devices, Inc. [AMD/ATI]" "Rembrandt Radeon High Definition Audio Controller" "" ""',
        '00:1f.6 "Ethernet controller" "Intel Corporation" "Ethernet Connection (2) I219-V" -r00 "" ""',
      ].join("\n"),
    );
    expect(gpus.map((g) => [g.slot, g.vendor, g.model])).toEqual([
      ["00:02.0", "Intel Corporation", "UHD Graphics 630"],
      ["01:00.0", "NVIDIA Corporation", "GA107GLM [RTX A2000 Mobile]"],
      ["02:00.0", "Advanced Micro Devices, Inc. [AMD/ATI]", "Raphael"],
    ]);
  });

  it("returns no GPUs without output", () => {
    expect(parseLspci(null)).toEqual([]);
    expect(parseLspci("")).toEqual([]);
  });
});

/** A fake `/sys/class/net`: interface name → files under it, `device` as a dir. */
function fakeNet(
  root: string,
  interfaces: Record<
    string,
    {
      files: Record<string, string>;
      physical: boolean;
      driver?: string;
      speedUnreadable?: boolean;
    }
  >,
): NicReaderOptions {
  const strip = (path: string) => path.replace(/\/+$/, "");
  const parts = (path: string): string[] => {
    const p = strip(path);
    if (!p.startsWith(`${root}/`)) return [];
    return p.slice(root.length + 1).split("/");
  };
  return {
    root,
    readDir: async (path) => {
      if (strip(path) === root) return Object.keys(interfaces);
      const [name, ...rest] = parts(path);
      const iface = name === undefined ? undefined : interfaces[name];
      if (!iface) throw new Error(`ENOENT: ${path}`);
      if (rest.length === 0) {
        return [
          ...Object.keys(iface.files),
          ...(iface.physical ? ["device"] : []),
        ];
      }
      if (rest.length === 1 && rest[0] === "device" && iface.physical) {
        return iface.driver ? ["driver", "vendor"] : ["vendor"];
      }
      throw new Error(`ENOENT: ${path}`);
    },
    readValue: async (path) => {
      const [name, ...rest] = parts(path);
      const iface = name === undefined ? undefined : interfaces[name];
      const file = rest.join("/");
      if (!iface) throw new Error(`ENOENT: ${path}`);
      if (file === "speed" && iface.speedUnreadable) {
        throw new Error(`EINVAL: ${path}`);
      }
      const value = iface.files[file];
      if (value === undefined) throw new Error(`ENOENT: ${path}`);
      return value;
    },
    readLink: async (path) => {
      const [name, ...rest] = parts(path);
      const iface = name === undefined ? undefined : interfaces[name];
      if (!iface?.physical) throw new Error(`ENOENT: ${path}`);
      const link = rest.join("/");
      if (link === "device") return `../../../0000:00:1f.6`;
      if (link === "device/driver" && iface.driver) {
        return `../../../../bus/pci/drivers/${iface.driver}`;
      }
      throw new Error(`ENOENT: ${path}`);
    },
  };
}

describe("readNics", () => {
  const ROOT = "/fake/sys/class/net";

  it("lists only physical interfaces, sorted by name", async () => {
    const nics = await readNics(
      fakeNet(ROOT, {
        wlp2s0: {
          physical: true,
          driver: "iwlwifi",
          files: {
            address: "a0:b1:c2:d3:e4:f5\n",
            operstate: "dormant\n",
            speed: "-1\n",
          },
        },
        lo: {
          physical: false,
          files: { address: "00:00:00:00:00:00\n", operstate: "unknown\n" },
        },
        eno1: {
          physical: true,
          driver: "e1000e",
          files: {
            address: "4C:CC:6A:5E:21:9B\n",
            operstate: "up\n",
            speed: "1000\n",
          },
        },
        docker0: {
          physical: false,
          files: {
            address: "02:42:ac:11:00:01\n",
            operstate: "down\n",
            speed: "-1\n",
          },
        },
        veth1a2b3c: {
          physical: false,
          files: {
            address: "6e:11:22:33:44:55\n",
            operstate: "up\n",
            speed: "10000\n",
          },
        },
        tailscale0: { physical: false, files: { operstate: "unknown\n" } },
        enp3s0: {
          physical: true,
          driver: "r8169",
          files: {
            address: "00:00:00:00:00:00\n",
            operstate: "down\n",
            speed: "0\n",
          },
        },
      }),
    );
    expect(nics).toEqual([
      {
        name: "eno1",
        driver: "e1000e",
        macAddress: "4c:cc:6a:5e:21:9b",
        speedMbps: 1000,
        state: "up",
      },
      {
        name: "enp3s0",
        driver: "r8169",
        macAddress: null,
        speedMbps: null,
        state: "down",
      },
      {
        name: "wlp2s0",
        driver: "iwlwifi",
        macAddress: "a0:b1:c2:d3:e4:f5",
        speedMbps: null,
        state: "dormant",
      },
    ]);
  });

  it("reports no speed when the kernel refuses to read it on a down link", async () => {
    const nics = await readNics(
      fakeNet(ROOT, {
        eno1: {
          physical: true,
          driver: "e1000e",
          speedUnreadable: true,
          files: { address: "4c:cc:6a:5e:21:9b\n", operstate: "down\n" },
        },
      }),
    );
    expect(nics).toHaveLength(1);
    expect(nics[0]?.speedMbps).toBeNull();
    expect(nics[0]?.state).toBe("down");
  });

  it("reads the fixture sysfs tree from disk", async () => {
    const nics = await readNics({ root: join(BASE, "net") });
    expect(nics).toEqual([
      {
        name: "eno1",
        driver: "e1000e",
        macAddress: "4c:cc:6a:5e:21:9b",
        speedMbps: 1000,
        state: "up",
      },
    ]);
  });
});

describe("readHardwareFiles", () => {
  it("reads the fixture collector directory, keying device and UPS files by their names", async () => {
    const files = await readHardwareFiles({ dir: BASE });
    expect(files.collected).toBe(fixture(BASE, "collected.json"));
    expect(files.smartctlScan).toBe(fixture(BASE, "smartctl-scan.json"));
    expect(Object.keys(files.smartctl).sort()).toEqual([
      "nvme0",
      "sda",
      "sdb",
      "sdc",
    ]);
    expect(files.smartctl.sdb).toBe(fixture(BASE, "smartctl-sdb.json"));
    expect(files.dmidecode).toBe(fixture(BASE, "dmidecode.txt"));
    expect(files.lspci).toBe(fixture(BASE, "lspci.txt"));
    expect(files.upsc).toEqual({});
  });

  it("returns nulls and empty maps for files that are not there", async () => {
    const contents: Record<string, string> = {
      "collected.json": collectedJson("2026-12-18T12:00:00Z"),
      "upsc-cyberpower.txt": "ups.status: OL\n",
      "smartctl-nvme0.json": "{}",
    };
    const files = await readHardwareFiles({
      dir: "/var/lib/forge-hardware",
      readDir: async () => Object.keys(contents),
      readText: async (path) => {
        const name = path.split("/").at(-1) ?? "";
        const value = contents[name];
        if (value === undefined) throw new Error(`ENOENT: ${path}`);
        return value;
      },
    });
    expect(files).toEqual({
      collected: contents["collected.json"] ?? null,
      smartctlScan: null,
      smartctl: { nvme0: "{}" },
      dmidecode: null,
      upsc: { cyberpower: "ups.status: OL\n" },
      lspci: null,
    });
  });

  it("returns an empty set when the directory does not exist", async () => {
    const files = await readHardwareFiles({
      dir: "/var/lib/forge-hardware",
      readDir: async (path) => {
        throw new Error(`ENOENT: ${path}`);
      },
      readText: async (path) => {
        throw new Error(`ENOENT: ${path}`);
      },
    });
    expect(files).toEqual(emptyFiles());
  });
});

describe("readHardware on the fixture host", () => {
  const now = new Date("2026-12-18T12:10:00Z");

  it("assembles a schema-valid snapshot of the whole host", async () => {
    const snapshot = await readHardware({
      dir: BASE,
      nics: { root: join(BASE, "net") },
      now: () => now,
    });
    expect(() => forgeHardwareSnapshotSchema.parse(snapshot)).not.toThrow();
    expect(Date.parse(snapshot.collectedAt ?? "")).toBe(
      Date.parse("2026-12-18T12:00:00Z"),
    );
    expect(snapshot.stale.stale).toBe(false);
    expect(snapshot.stale.ageSeconds).toBe(600);
    expect(snapshot.disks.map((d) => d.device)).toEqual([
      "/dev/nvme0",
      "/dev/sda",
      "/dev/sdb",
      "/dev/sdc",
    ]);
    expect(snapshot.disks.map((d) => d.kind)).toEqual([
      "nvme",
      "ssd",
      "hdd",
      "hdd",
    ]);
    expect(snapshot.disks.every((d) => d.smartAvailable)).toBe(true);
    expect(snapshot.memory.totalBytes).toBe(32 * GiB);
    expect(snapshot.board?.productName).toBe("Z370 GAMING PLUS (MS-7B61)");
    expect(snapshot.bios?.version).toBe("1.D0");
    expect(snapshot.cpu?.cores).toBe(6);
    expect(snapshot.ups).toEqual([]);
    expect(snapshot.gpus.map((g) => g.slot)).toEqual(["00:02.0"]);
    expect(snapshot.nics.map((n) => n.macAddress)).toEqual([
      "4c:cc:6a:5e:21:9b",
    ]);
    expect(snapshot.tools).toHaveLength(8);
    expect(snapshot.tools.find((t) => t.name === "upsc-list")?.state).toBe(
      "missing",
    );
  });

  it("picks up the second NVMe on the upgraded host", async () => {
    const snapshot = await readHardware({
      dir: UPGRADED,
      nics: { root: join(UPGRADED, "net") },
      now: () => new Date("2026-12-20T12:00:00Z"),
    });
    expect(snapshot.disks.map((d) => d.device)).toEqual([
      "/dev/nvme0",
      "/dev/nvme1",
      "/dev/sda",
      "/dev/sdb",
      "/dev/sdc",
    ]);
    expect(snapshot.memory.totalBytes).toBe(64 * GiB);
  });

  it("goes stale when the collector has been silent for an hour", async () => {
    const snapshot = await readHardware({
      dir: BASE,
      nics: { root: join(BASE, "net") },
      now: () => new Date("2026-12-18T13:00:00Z"),
    });
    expect(snapshot.stale).toEqual({
      stale: true,
      ageSeconds: 3600,
      reason: "Last collected 60 minutes ago",
    });
  });

  it("passes UPS files through and drops ones without readings", () => {
    const snapshot = buildHardwareSnapshot({
      files: emptyFiles({
        upsc: {
          cyberpower: "battery.charge: 100\nups.status: OL\n",
          ghost: "Error: Driver not connected\n",
        },
      }),
      nics: [],
      now,
    });
    expect(snapshot.ups.map((u) => u.name)).toEqual(["cyberpower"]);
  });
});
