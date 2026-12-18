import { describe, expect, it } from "bun:test";
import {
  FORGE_HARDWARE_COMPONENT_KINDS,
  type ForgeHardwareComponentKind,
  type ForgeHardwareSnapshot,
  forgeHardwareSnapshotSchema,
} from "@repo/schemas/cloud";
import type { z } from "zod";

import {
  diffInventory,
  type HardwareChangeEvent,
  type HardwareComponent,
  hardwareComponents,
  observedKinds,
  type StoredHardwareComponent,
} from "./hardware-inventory";

type SnapshotInput = z.input<typeof forgeHardwareSnapshotSchema>;

function snapshot(input: SnapshotInput = {}): ForgeHardwareSnapshot {
  return forgeHardwareSnapshotSchema.parse(input);
}

const ALL_TOOLS_OK = [
  { name: "smartctl-scan", state: "ok" as const, exitCode: 0 },
  { name: "dmidecode", state: "ok" as const, exitCode: 0 },
  { name: "upsc-list", state: "ok" as const, exitCode: 0 },
  { name: "lspci", state: "ok" as const, exitCode: 0 },
];

const FULL_HOST: SnapshotInput = {
  collectedAt: "2026-12-18T12:00:00.000Z",
  tools: ALL_TOOLS_OK,
  disks: [
    {
      device: "/dev/nvme0",
      model: "Samsung SSD 970 EVO Plus 1TB",
      serial: "S4EWNX0M512345A",
      firmware: "4B2QEXM7",
      capacityBytes: 1_000_204_886_016,
      kind: "nvme",
      protocol: "NVMe",
      smartAvailable: true,
      smartPassed: true,
      temperatureCelsius: 38,
      powerOnHours: 21_873,
    },
    {
      device: "/dev/sdx",
      model: "Generic USB",
      serial: null,
      kind: "unknown",
    },
  ],
  memory: {
    totalBytes: 16 * 1024 ** 3,
    maxCapacityBytes: 64 * 1024 ** 3,
    slots: [
      { locator: "DIMM_A1", populated: false },
      {
        locator: "DIMM_A2",
        bankLocator: "BANK 1",
        populated: true,
        sizeBytes: 16 * 1024 ** 3,
        type: "DDR4",
        formFactor: "DIMM",
        speedMtps: 3200,
        configuredSpeedMtps: 2666,
        manufacturer: "Crucial Technology",
        partNumber: "BLS16G4D32AESB.M16FE",
        serial: "8A1C0E3B",
        rank: 2,
      },
    ],
    attention: [],
  },
  board: {
    manufacturer: "Micro-Star International Co., Ltd.",
    productName: "Z370 GAMING PLUS (MS-7B61)",
    version: "1.0",
    serial: "07B6112_L21E8601190",
  },
  bios: {
    vendor: "American Megatrends Inc.",
    version: "1.D0",
    releaseDate: "10/11/2018",
  },
  cpu: {
    socket: "U3E1",
    manufacturer: "Intel(R) Corporation",
    model: "Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz",
    cores: 6,
    threads: 12,
    maxSpeedMhz: 8300,
    currentSpeedMhz: 3700,
  },
  ups: [
    {
      name: "cyberpower",
      manufacturer: "CPS",
      model: "CP1500EPFCLCD",
      serial: "CTHJV2000123",
      status: ["OL"],
      chargePercent: 100,
    },
  ],
  nics: [
    {
      name: "eno1",
      driver: "e1000e",
      macAddress: "4c:cc:6a:5e:21:9b",
      speedMbps: 1000,
      state: "up",
    },
    {
      name: "wlp2s0",
      driver: "iwlwifi",
      macAddress: null,
      speedMbps: null,
      state: "down",
    },
  ],
  gpus: [
    {
      slot: "00:02.0",
      vendor: "Intel Corporation",
      model: "CoffeeLake-S GT2 [UHD Graphics 630]",
      kind: "VGA compatible controller",
    },
  ],
};

function find(
  components: HardwareComponent[],
  kind: ForgeHardwareComponentKind,
  key: string,
): HardwareComponent | undefined {
  return components.find((c) => c.kind === kind && c.key === key);
}

function stored(
  components: HardwareComponent[],
  removedAt: Date | null = null,
): StoredHardwareComponent[] {
  return components.map((c) => ({ ...c, removedAt }));
}

function eventKey(e: HardwareChangeEvent): string {
  return `${e.kind} ${e.componentKind} ${e.componentKey}`;
}

function sortEvents(events: HardwareChangeEvent[]): HardwareChangeEvent[] {
  return [...events].sort((a, b) => eventKey(a).localeCompare(eventKey(b)));
}

function presentKeys(components: HardwareComponent[]): string[] {
  return components.map((c) => `${c.kind}:${c.key}`).sort();
}

describe("hardwareComponents identity", () => {
  const components = hardwareComponents(snapshot(FULL_HOST));

  it("keys a disk by serial", () => {
    expect(find(components, "disk", "S4EWNX0M512345A")).toBeDefined();
  });

  it("keys a disk without a serial by model@device", () => {
    expect(find(components, "disk", "Generic USB@/dev/sdx")).toBeDefined();
  });

  it("keys DIMMs by slot locator and skips empty slots", () => {
    const dimms = components.filter((c) => c.kind === "dimm").map((c) => c.key);
    expect(dimms).toEqual(["DIMM_A2"]);
  });

  it("keys the board, BIOS and CPU socket", () => {
    expect(find(components, "board", "board")).toBeDefined();
    expect(find(components, "bios", "bios")).toBeDefined();
    expect(find(components, "cpu", "U3E1")).toBeDefined();
  });

  it("keys a CPU with no socket name as cpu", () => {
    const noSocket = hardwareComponents(
      snapshot({ cpu: { socket: null, model: "Intel(R) Core(TM) i7-8700K" } }),
    );
    expect(noSocket.filter((c) => c.kind === "cpu").map((c) => c.key)).toEqual([
      "cpu",
    ]);
  });

  it("keys a UPS by name, a NIC by MAC else name, and a GPU by PCI slot", () => {
    expect(find(components, "ups", "cyberpower")).toBeDefined();
    expect(find(components, "nic", "4c:cc:6a:5e:21:9b")).toBeDefined();
    expect(find(components, "nic", "wlp2s0")).toBeDefined();
    expect(find(components, "gpu", "00:02.0")).toBeDefined();
  });

  it("names exactly the parts in the snapshot", () => {
    expect(presentKeys(components)).toEqual(
      [
        "disk:S4EWNX0M512345A",
        "disk:Generic USB@/dev/sdx",
        "dimm:DIMM_A2",
        "board:board",
        "bios:bios",
        "cpu:U3E1",
        "ups:cyberpower",
        "nic:4c:cc:6a:5e:21:9b",
        "nic:wlp2s0",
        "gpu:00:02.0",
      ].sort(),
    );
  });

  it("yields no board, BIOS or CPU when the snapshot has none", () => {
    const bare = hardwareComponents(snapshot({}));
    expect(bare).toEqual([]);
  });
});

describe("hardwareComponents values hold only identity fields", () => {
  const components = hardwareComponents(snapshot(FULL_HOST));

  it("disk: model, serial, firmware, capacity, and disk kind as type", () => {
    expect(find(components, "disk", "S4EWNX0M512345A")?.value).toEqual({
      model: "Samsung SSD 970 EVO Plus 1TB",
      serial: "S4EWNX0M512345A",
      firmware: "4B2QEXM7",
      capacityBytes: 1_000_204_886_016,
      type: "nvme",
    });
  });

  it("dimm: size, part, serial, manufacturer, type, speeds", () => {
    expect(find(components, "dimm", "DIMM_A2")?.value).toEqual({
      sizeBytes: 16 * 1024 ** 3,
      partNumber: "BLS16G4D32AESB.M16FE",
      serial: "8A1C0E3B",
      manufacturer: "Crucial Technology",
      type: "DDR4",
      speedMtps: 3200,
      configuredSpeedMtps: 2666,
    });
  });

  it("board, BIOS and CPU", () => {
    expect(find(components, "board", "board")?.value).toEqual({
      manufacturer: "Micro-Star International Co., Ltd.",
      productName: "Z370 GAMING PLUS (MS-7B61)",
      version: "1.0",
      serial: "07B6112_L21E8601190",
    });
    expect(find(components, "bios", "bios")?.value).toEqual({
      vendor: "American Megatrends Inc.",
      version: "1.D0",
      releaseDate: "10/11/2018",
    });
    expect(find(components, "cpu", "U3E1")?.value).toEqual({
      model: "Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz",
      manufacturer: "Intel(R) Corporation",
      cores: 6,
      threads: 12,
    });
  });

  it("ups, nic and gpu", () => {
    expect(find(components, "ups", "cyberpower")?.value).toEqual({
      manufacturer: "CPS",
      model: "CP1500EPFCLCD",
      serial: "CTHJV2000123",
    });
    expect(find(components, "nic", "4c:cc:6a:5e:21:9b")?.value).toEqual({
      name: "eno1",
      driver: "e1000e",
      macAddress: "4c:cc:6a:5e:21:9b",
    });
    expect(find(components, "gpu", "00:02.0")?.value).toEqual({
      vendor: "Intel Corporation",
      model: "CoffeeLake-S GT2 [UHD Graphics 630]",
    });
  });
});

describe("observedKinds", () => {
  it("observes every kind when every tool ran", () => {
    expect(
      [...observedKinds(snapshot({ tools: ALL_TOOLS_OK }))].sort(),
    ).toEqual([...FORGE_HARDWARE_COMPONENT_KINDS].sort());
  });

  it("always observes NICs, even with no collector output", () => {
    expect([...observedKinds(snapshot({ tools: [] }))]).toEqual(["nic"]);
  });

  it("drops disks when the scan failed or is missing", () => {
    const failed = observedKinds(
      snapshot({
        tools: ALL_TOOLS_OK.map((t) =>
          t.name === "smartctl-scan"
            ? { ...t, state: "failed" as const, exitCode: 2 }
            : t,
        ),
      }),
    );
    expect(failed.has("disk")).toBe(false);
    expect(failed.has("dimm")).toBe(true);

    const missing = observedKinds(
      snapshot({
        tools: ALL_TOOLS_OK.filter((t) => t.name !== "smartctl-scan"),
      }),
    );
    expect(missing.has("disk")).toBe(false);
  });

  it("drops memory, board, BIOS and CPU together when dmidecode did not run", () => {
    const kinds = observedKinds(
      snapshot({
        tools: ALL_TOOLS_OK.map((t) =>
          t.name === "dmidecode"
            ? { ...t, state: "missing" as const, exitCode: null }
            : t,
        ),
      }),
    );
    for (const kind of ["dimm", "board", "bios", "cpu"] as const) {
      expect(kinds.has(kind)).toBe(false);
    }
    expect(kinds.has("disk")).toBe(true);
  });

  it("drops UPS when upsc-list did not succeed and GPUs when lspci did not", () => {
    const kinds = observedKinds(
      snapshot({
        tools: ALL_TOOLS_OK.map((t) =>
          t.name === "upsc-list" || t.name === "lspci"
            ? { ...t, state: "failed" as const, exitCode: 1 }
            : t,
        ),
      }),
    );
    expect(kinds.has("ups")).toBe(false);
    expect(kinds.has("gpu")).toBe(false);
    expect(kinds.has("nic")).toBe(true);
  });
});

describe("diffInventory", () => {
  const base = snapshot(FULL_HOST);
  const baseComponents = hardwareComponents(base);
  const allObserved = observedKinds(base);

  it("records the first snapshot as a silent baseline", () => {
    const diff = diffInventory({
      stored: [],
      current: baseComponents,
      observed: allObserved,
    });
    expect(diff.events).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(presentKeys(diff.present)).toEqual(presentKeys(baseComponents));
  });

  it("reports nothing when the same parts come back with different health readings", () => {
    const hot = snapshot({
      ...FULL_HOST,
      disks: [
        {
          device: "/dev/nvme1",
          model: "Samsung SSD 970 EVO Plus 1TB",
          serial: "S4EWNX0M512345A",
          firmware: "4B2QEXM7",
          capacityBytes: 1_000_204_886_016,
          kind: "nvme",
          smartAvailable: true,
          smartPassed: false,
          temperatureCelsius: 81,
          powerOnHours: 30_000,
          attention: ["Temperature 81°C"],
        },
        {
          device: "/dev/sdx",
          model: "Generic USB",
          serial: null,
          kind: "unknown",
        },
      ],
      nics: [
        {
          name: "eno1",
          driver: "e1000e",
          macAddress: "4c:cc:6a:5e:21:9b",
          speedMbps: null,
          state: "down",
        },
        {
          name: "wlp2s0",
          driver: "iwlwifi",
          macAddress: null,
          speedMbps: 866,
          state: "up",
        },
      ],
      cpu: { ...FULL_HOST.cpu, currentSpeedMhz: 800 },
      ups: [
        {
          name: "cyberpower",
          manufacturer: "CPS",
          model: "CP1500EPFCLCD",
          serial: "CTHJV2000123",
          status: ["OB", "LB"],
          onBattery: true,
          chargePercent: 9,
        },
      ],
    });
    const current = hardwareComponents(hot);
    const diff = diffInventory({
      stored: stored(baseComponents),
      current,
      observed: observedKinds(hot),
    });
    expect(diff.events).toEqual([]);
    expect(diff.removed).toEqual([]);
    expect(presentKeys(diff.present)).toEqual(presentKeys(current));
  });

  it("marks a part with no row as added", () => {
    const withGpu = snapshot({
      ...FULL_HOST,
      gpus: [
        ...(FULL_HOST.gpus ?? []),
        {
          slot: "01:00.0",
          vendor: "NVIDIA Corporation",
          model: "GA107 [RTX A2000]",
          kind: "3D controller",
        },
      ],
    });
    const diff = diffInventory({
      stored: stored(baseComponents),
      current: hardwareComponents(withGpu),
      observed: observedKinds(withGpu),
    });
    expect(diff.events).toHaveLength(1);
    expect(diff.events[0]).toMatchObject({
      kind: "added",
      componentKind: "gpu",
      componentKey: "01:00.0",
    });
    expect(diff.removed).toEqual([]);
  });

  it("marks a part whose row was removed as returned", () => {
    const ups = find(baseComponents, "ups", "cyberpower");
    if (!ups) throw new Error("fixture has no UPS");
    const rows: StoredHardwareComponent[] = [
      ...stored(baseComponents.filter((c) => c !== ups)),
      { ...ups, removedAt: new Date("2026-12-10T00:00:00Z") },
    ];
    const diff = diffInventory({
      stored: rows,
      current: baseComponents,
      observed: allObserved,
    });
    expect(diff.events).toEqual([
      {
        kind: "added",
        componentKind: "ups",
        componentKey: "cyberpower",
        label: ups.label,
        detail: `${ups.label} (returned)`,
      },
    ]);
    expect(presentKeys(diff.present)).toContain("ups:cyberpower");
  });

  it("reports a returned part only as added even if its fields changed while away", () => {
    const bios = find(baseComponents, "bios", "bios");
    if (!bios) throw new Error("fixture has no BIOS");
    const rows: StoredHardwareComponent[] = [
      ...stored(baseComponents.filter((c) => c !== bios)),
      {
        ...bios,
        value: { ...bios.value, version: "0.90" },
        removedAt: new Date("2026-12-10T00:00:00Z"),
      },
    ];
    const diff = diffInventory({
      stored: rows,
      current: baseComponents,
      observed: allObserved,
    });
    expect(diff.events.map(eventKey)).toEqual(["added bios bios"]);
  });

  it("describes a change field by field, alphabetically, with null as none", () => {
    const disk = find(baseComponents, "disk", "S4EWNX0M512345A");
    if (!disk) throw new Error("fixture has no NVMe");
    const rows: StoredHardwareComponent[] = [
      ...stored(baseComponents.filter((c) => c !== disk)),
      {
        ...disk,
        value: {
          ...disk.value,
          firmware: null,
          capacityBytes: 500_107_862_016,
          model: "Samsung SSD 970 EVO 1TB",
        },
        removedAt: null,
      },
    ];
    const diff = diffInventory({
      stored: rows,
      current: baseComponents,
      observed: allObserved,
    });
    expect(diff.events).toEqual([
      {
        kind: "changed",
        componentKind: "disk",
        componentKey: "S4EWNX0M512345A",
        label: disk.label,
        detail:
          "capacityBytes: 500107862016 → 1000204886016; firmware: none → 4B2QEXM7; model: Samsung SSD 970 EVO 1TB → Samsung SSD 970 EVO Plus 1TB",
      },
    ]);
  });

  it("shows a value going away as none", () => {
    const nic = find(baseComponents, "nic", "4c:cc:6a:5e:21:9b");
    if (!nic) throw new Error("fixture has no eno1");
    const noDriver = snapshot({
      ...FULL_HOST,
      nics: [
        {
          name: "eno1",
          driver: null,
          macAddress: "4c:cc:6a:5e:21:9b",
          speedMbps: 1000,
          state: "up",
        },
        {
          name: "wlp2s0",
          driver: "iwlwifi",
          macAddress: null,
          speedMbps: null,
          state: "down",
        },
      ],
    });
    const diff = diffInventory({
      stored: stored(baseComponents),
      current: hardwareComponents(noDriver),
      observed: observedKinds(noDriver),
    });
    expect(diff.events.map((e) => [eventKey(e), e.detail])).toEqual([
      ["changed nic 4c:cc:6a:5e:21:9b", "driver: e1000e → none"],
    ]);
  });

  it("removes a live part that is gone from an observed kind", () => {
    const noUps = snapshot({ ...FULL_HOST, ups: [] });
    const diff = diffInventory({
      stored: stored(baseComponents),
      current: hardwareComponents(noUps),
      observed: observedKinds(noUps),
    });
    expect(diff.removed).toEqual([{ kind: "ups", key: "cyberpower" }]);
    expect(diff.events.map(eventKey)).toEqual(["removed ups cyberpower"]);
    expect(presentKeys(diff.present)).not.toContain("ups:cyberpower");
  });

  it("never removes parts of a kind whose tool did not run", () => {
    const blind = snapshot({
      ...FULL_HOST,
      tools: ALL_TOOLS_OK.map((t) =>
        t.name === "smartctl-scan" || t.name === "dmidecode"
          ? { ...t, state: "failed" as const, exitCode: 1 }
          : t.name === "lspci" || t.name === "upsc-list"
            ? { ...t, state: "missing" as const, exitCode: null }
            : t,
      ),
      disks: [],
      memory: {
        totalBytes: 0,
        maxCapacityBytes: null,
        slots: [],
        attention: [],
      },
      board: null,
      bios: null,
      cpu: null,
      ups: [],
      gpus: [],
    });
    const diff = diffInventory({
      stored: stored(baseComponents),
      current: hardwareComponents(blind),
      observed: observedKinds(blind),
    });
    expect(diff.removed).toEqual([]);
    expect(diff.events).toEqual([]);
  });

  it("always removes a NIC that is gone", () => {
    const noTools = snapshot({
      ...FULL_HOST,
      tools: [],
      nics: [FULL_HOST.nics?.[0] ?? { name: "eno1" }],
    });
    const diff = diffInventory({
      stored: stored(baseComponents),
      current: hardwareComponents(noTools),
      observed: observedKinds(noTools),
    });
    expect(diff.removed).toEqual([{ kind: "nic", key: "wlp2s0" }]);
  });

  it("does not remove a row that is already removed", () => {
    const ups = find(baseComponents, "ups", "cyberpower");
    if (!ups) throw new Error("fixture has no UPS");
    const noUps = snapshot({ ...FULL_HOST, ups: [] });
    const diff = diffInventory({
      stored: [
        ...stored(baseComponents.filter((c) => c !== ups)),
        { ...ups, removedAt: new Date("2026-12-10T00:00:00Z") },
      ],
      current: hardwareComponents(noUps),
      observed: observedKinds(noUps),
    });
    expect(diff.removed).toEqual([]);
    expect(diff.events).toEqual([]);
  });

  it("marks every present part as present, changed or not, so its last-seen moves", () => {
    const withGpu = snapshot({
      ...FULL_HOST,
      gpus: [
        {
          slot: "01:00.0",
          vendor: "NVIDIA Corporation",
          model: "GA107",
          kind: "3D controller",
        },
      ],
    });
    const current = hardwareComponents(withGpu);
    const diff = diffInventory({
      stored: stored(baseComponents),
      current,
      observed: observedKinds(withGpu),
    });
    expect(presentKeys(diff.present)).toEqual(presentKeys(current));
  });

  it("is idempotent: applying the same snapshot twice yields no events the second time", () => {
    const withGpu = snapshot({
      ...FULL_HOST,
      gpus: [
        {
          slot: "01:00.0",
          vendor: "NVIDIA Corporation",
          model: "GA107",
          kind: "3D controller",
        },
      ],
    });
    const current = hardwareComponents(withGpu);
    const first = diffInventory({
      stored: stored(baseComponents),
      current,
      observed: observedKinds(withGpu),
    });
    const removedKeys = new Set(first.removed.map((r) => `${r.kind}:${r.key}`));
    const afterFirst: StoredHardwareComponent[] = [
      ...stored(first.present),
      ...baseComponents
        .filter((c) => removedKeys.has(`${c.kind}:${c.key}`))
        .map((c) => ({ ...c, removedAt: new Date("2026-12-18T12:00:00Z") })),
    ];
    const second = diffInventory({
      stored: afterFirst,
      current,
      observed: observedKinds(withGpu),
    });
    expect(second.events).toEqual([]);
    expect(second.removed).toEqual([]);
  });
});

describe("diffInventory on a disk kind change", () => {
  it("reports the disk kind under type", () => {
    const ssd = snapshot({
      tools: ALL_TOOLS_OK,
      disks: [
        {
          device: "/dev/sda",
          model: "Samsung SSD 860 EVO 500GB",
          serial: "S3Z1NB0K123456",
          firmware: "RVT02B6Q",
          capacityBytes: 500_107_862_016,
          kind: "ssd",
        },
      ],
    });
    const nvmeView = snapshot({
      tools: ALL_TOOLS_OK,
      disks: [
        {
          device: "/dev/sda",
          model: "Samsung SSD 860 EVO 500GB",
          serial: "S3Z1NB0K123456",
          firmware: "RVT02B6Q",
          capacityBytes: 500_107_862_016,
          kind: "nvme",
        },
      ],
    });
    const diff = diffInventory({
      stored: stored(hardwareComponents(ssd)),
      current: hardwareComponents(nvmeView),
      observed: observedKinds(nvmeView),
    });
    expect(diff.events.map((e) => [eventKey(e), e.detail])).toEqual([
      ["changed disk S3Z1NB0K123456", "type: ssd → nvme"],
    ]);
  });
});

/**
 * Hand-built mirrors of `apps/deploy-agent/src/host/fixtures/hardware` and
 * `hardware-upgraded`: the identity fields those smartctl, dmidecode, lspci
 * and sysfs files hold, plus a few health readings that must not matter.
 */
const GiB = 1024 ** 3;

const FIXTURE_TOOLS = (devices: string[]) => [
  { name: "smartctl-scan", state: "ok" as const, exitCode: 0 },
  { name: "dmidecode", state: "ok" as const, exitCode: 0 },
  { name: "upsc-list", state: "missing" as const, exitCode: null },
  { name: "lspci", state: "ok" as const, exitCode: 0 },
  ...devices.map((d) => ({
    name: `smartctl-${d}`,
    state: "ok" as const,
    exitCode: 0,
  })),
];

const FIXTURE_DISKS = {
  nvme0: {
    device: "/dev/nvme0",
    model: "Samsung SSD 970 EVO Plus 1TB",
    serial: "S4EWNX0M512345A",
    firmware: "4B2QEXM7",
    capacityBytes: 1_000_204_886_016,
    kind: "nvme" as const,
    protocol: "NVMe",
    smartAvailable: true,
    smartPassed: true,
    temperatureCelsius: 38,
    powerOnHours: 21_873,
  },
  nvme1: {
    device: "/dev/nvme1",
    model: "KINGSTON SNV2S500G",
    serial: "50026B7685C0D2F1",
    firmware: "SBKS1103",
    capacityBytes: 500_107_862_016,
    kind: "nvme" as const,
    protocol: "NVMe",
    smartAvailable: true,
    smartPassed: true,
    temperatureCelsius: 41,
    powerOnHours: 3920,
  },
  sda: {
    device: "/dev/sda",
    model: "TOSHIBA-TR200",
    serial: "88GB52Y2KR2G",
    firmware: "SBFA12.2",
    capacityBytes: 240_057_409_536,
    kind: "ssd" as const,
    protocol: "ATA",
    smartAvailable: true,
    smartPassed: true,
    temperatureCelsius: 31,
  },
  sdb: {
    device: "/dev/sdb",
    model: "ST1000DM010-2EP102",
    serial: "Z9A3K2JD",
    firmware: "CC43",
    capacityBytes: 1_000_204_886_016,
    kind: "hdd" as const,
    protocol: "ATA",
    rotationRateRpm: 7200,
    smartAvailable: true,
    smartPassed: true,
    attention: ["8 reallocated sectors"],
  },
  sdc: {
    device: "/dev/sdc",
    model: "ST8000DM004-2CX188",
    serial: "ZR14W7PE",
    firmware: "0001",
    capacityBytes: 8_001_563_222_016,
    kind: "hdd" as const,
    protocol: "ATA",
    rotationRateRpm: 5425,
    smartAvailable: true,
    smartPassed: true,
  },
};

const emptySlot = (locator: string, bankLocator: string) => ({
  locator,
  bankLocator,
  populated: false,
});

const crucialDimm = (
  locator: string,
  bankLocator: string,
  serial: string,
  configuredSpeedMtps: number,
) => ({
  locator,
  bankLocator,
  populated: true,
  sizeBytes: 16 * GiB,
  type: "DDR4",
  formFactor: "DIMM",
  speedMtps: 3200,
  configuredSpeedMtps,
  manufacturer: "Crucial Technology",
  partNumber: "BLS16G4D32AESB.M16FE",
  serial,
  rank: 2,
});

const FIXTURE_COMMON = {
  board: {
    manufacturer: "Micro-Star International Co., Ltd.",
    productName: "Z370 GAMING PLUS (MS-7B61)",
    version: "1.0",
    serial: "07B6112_L21E8601190",
  },
  cpu: {
    socket: "U3E1",
    manufacturer: "Intel(R) Corporation",
    model: "Intel(R) Core(TM) i7-8700K CPU @ 3.70GHz",
    cores: 6,
    threads: 12,
    maxSpeedMhz: 8300,
    currentSpeedMhz: 3700,
  },
  nics: [
    {
      name: "eno1",
      driver: "e1000e",
      macAddress: "4c:cc:6a:5e:21:9b",
      speedMbps: 1000,
      state: "up",
    },
  ],
  gpus: [
    {
      slot: "00:02.0",
      vendor: "Intel Corporation",
      model: "CoffeeLake-S GT2 [UHD Graphics 630]",
      kind: "VGA compatible controller",
    },
  ],
  ups: [],
};

const FIXTURE_BASE: SnapshotInput = {
  ...FIXTURE_COMMON,
  collectedAt: "2026-12-18T12:00:00.000Z",
  tools: FIXTURE_TOOLS(["sda", "sdb", "sdc", "nvme0"]),
  disks: [
    FIXTURE_DISKS.nvme0,
    FIXTURE_DISKS.sda,
    FIXTURE_DISKS.sdb,
    FIXTURE_DISKS.sdc,
  ],
  memory: {
    totalBytes: 32 * GiB,
    maxCapacityBytes: 64 * GiB,
    slots: [
      emptySlot("DIMM_A1", "BANK 0"),
      crucialDimm("DIMM_A2", "BANK 1", "8A1C0E3B", 2666),
      emptySlot("DIMM_B1", "BANK 2"),
      crucialDimm("DIMM_B2", "BANK 3", "8A1C0E5F", 2666),
    ],
    attention: [
      "DIMM_A2 runs at 2666 MT/s, rated 3200 MT/s",
      "DIMM_B2 runs at 2666 MT/s, rated 3200 MT/s",
    ],
  },
  bios: {
    vendor: "American Megatrends Inc.",
    version: "1.D0",
    releaseDate: "10/11/2018",
  },
};

const FIXTURE_UPGRADED: SnapshotInput = {
  ...FIXTURE_COMMON,
  collectedAt: "2026-12-20T12:00:00.000Z",
  tools: FIXTURE_TOOLS(["sda", "sdb", "sdc", "nvme0", "nvme1"]),
  disks: [
    FIXTURE_DISKS.nvme0,
    FIXTURE_DISKS.nvme1,
    FIXTURE_DISKS.sda,
    FIXTURE_DISKS.sdb,
    FIXTURE_DISKS.sdc,
  ],
  memory: {
    totalBytes: 64 * GiB,
    maxCapacityBytes: 64 * GiB,
    slots: [
      crucialDimm("DIMM_A1", "BANK 0", "8A9D41C2", 3200),
      crucialDimm("DIMM_A2", "BANK 1", "8A1C0E3B", 3200),
      crucialDimm("DIMM_B1", "BANK 2", "8A9D41D7", 3200),
      crucialDimm("DIMM_B2", "BANK 3", "8A1C0E5F", 3200),
    ],
    attention: [],
  },
  bios: {
    vendor: "American Megatrends Inc.",
    version: "1.F0",
    releaseDate: "03/08/2019",
  },
};

describe("diffInventory across the fixture upgrade", () => {
  const before = snapshot(FIXTURE_BASE);
  const after = snapshot(FIXTURE_UPGRADED);

  it("sees two new DIMMs, a Kingston NVMe, faster memory and a BIOS update", () => {
    const diff = diffInventory({
      stored: stored(hardwareComponents(before)),
      current: hardwareComponents(after),
      observed: observedKinds(after),
    });

    expect(diff.removed).toEqual([]);
    expect(
      sortEvents(diff.events).map((e) =>
        e.kind === "changed" ? [eventKey(e), e.detail] : [eventKey(e)],
      ),
    ).toEqual([
      ["added dimm DIMM_A1"],
      ["added dimm DIMM_B1"],
      ["added disk 50026B7685C0D2F1"],
      [
        "changed bios bios",
        "releaseDate: 10/11/2018 → 03/08/2019; version: 1.D0 → 1.F0",
      ],
      ["changed dimm DIMM_A2", "configuredSpeedMtps: 2666 → 3200"],
      ["changed dimm DIMM_B2", "configuredSpeedMtps: 2666 → 3200"],
    ]);
  });

  it("sees the reverse as removals and slower memory", () => {
    const diff = diffInventory({
      stored: stored(hardwareComponents(after)),
      current: hardwareComponents(before),
      observed: observedKinds(before),
    });

    expect(
      [...diff.removed].sort((a, b) =>
        `${a.kind}${a.key}`.localeCompare(`${b.kind}${b.key}`),
      ),
    ).toEqual([
      { kind: "dimm", key: "DIMM_A1" },
      { kind: "dimm", key: "DIMM_B1" },
      { kind: "disk", key: "50026B7685C0D2F1" },
    ]);
    expect(
      sortEvents(diff.events).map((e) =>
        e.kind === "changed" ? [eventKey(e), e.detail] : [eventKey(e)],
      ),
    ).toEqual([
      [
        "changed bios bios",
        "releaseDate: 03/08/2019 → 10/11/2018; version: 1.F0 → 1.D0",
      ],
      ["changed dimm DIMM_A2", "configuredSpeedMtps: 3200 → 2666"],
      ["changed dimm DIMM_B2", "configuredSpeedMtps: 3200 → 2666"],
      ["removed dimm DIMM_A1"],
      ["removed dimm DIMM_B1"],
      ["removed disk 50026B7685C0D2F1"],
    ]);
  });

  it("leaves UPS rows alone across the upgrade because upsc is not installed", () => {
    const fakeUps: StoredHardwareComponent = {
      kind: "ups",
      key: "cyberpower",
      label: "CPS CP1500EPFCLCD",
      value: {
        manufacturer: "CPS",
        model: "CP1500EPFCLCD",
        serial: "CTHJV2000123",
      },
      removedAt: null,
    };
    const diff = diffInventory({
      stored: [...stored(hardwareComponents(after)), fakeUps],
      current: hardwareComponents(after),
      observed: observedKinds(after),
    });
    expect(diff.removed).toEqual([]);
    expect(diff.events).toEqual([]);
  });
});
