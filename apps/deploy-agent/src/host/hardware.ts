import { readdir, readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";

import {
  type ForgeBios,
  type ForgeBoard,
  type ForgeCpuIdentity,
  type ForgeGpu,
  type ForgeHardwareDisk,
  type ForgeHardwareMemory,
  type ForgeHardwareNic,
  type ForgeHardwareSnapshot,
  type ForgeHardwareTool,
  type ForgeMemorySlot,
  type ForgeUps,
  forgeHardwareSnapshotSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

export const HARDWARE_DIR = "/var/lib/forge-hardware";
export const NET_ROOT = "/sys/class/net";
/** Three collector intervals: one missed run is noise, three is a dead timer. */
export const STALE_AFTER_MS = 30 * 60 * 1000;

const NVME_WEAR_WARN_PERCENT = 80;
const SSD_LIFE_WARN_PERCENT = 20;
const HDD_TEMPERATURE_WARN_CELSIUS = 55;
const FLASH_TEMPERATURE_WARN_CELSIUS = 70;

const collectedSchema = z.object({
  collectedAt: z.string(),
  tools: z
    .record(
      z.string(),
      z.object({
        present: z.boolean(),
        exitCode: z.number().nullable(),
      }),
    )
    .default({}),
});

export interface HardwareFiles {
  collected: string | null;
  smartctlScan: string | null;
  /** Keyed by the file's `<dev>` part: `smartctl-<dev>.json`. */
  smartctl: Record<string, string>;
  dmidecode: string | null;
  /** Keyed by the file's `<ups>` part: `upsc-<ups>.txt`. */
  upsc: Record<string, string>;
  lspci: string | null;
}

const recordSchema = z.record(z.string(), z.unknown());

function asRecord(value: unknown): Record<string, unknown> | null {
  if (Array.isArray(value)) return null;
  const parsed = recordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function parseJson(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function toolState(
  name: string,
  present: boolean,
  exitCode: number | null,
): ForgeHardwareTool["state"] {
  if (!present) return "missing";
  if (exitCode === null || exitCode === 0) return "ok";
  // smartctl's exit status is a bitmask in which only the low two bits mean it
  // could not do its job; the rest report what it found on the disk. 124 is
  // `timeout` giving up, which is not a bitmask value.
  if (name.startsWith("smartctl-") && name !== "smartctl-scan") {
    return exitCode === 124 || (exitCode & 0b11) !== 0 ? "failed" : "ok";
  }
  return "failed";
}

export function parseCollected(raw: string | null): {
  collectedAt: string | null;
  tools: ForgeHardwareTool[];
} {
  const parsed = collectedSchema.safeParse(parseJson(raw));
  if (!parsed.success) return { collectedAt: null, tools: [] };
  const at = new Date(parsed.data.collectedAt);
  return {
    collectedAt: Number.isNaN(at.getTime()) ? null : at.toISOString(),
    tools: Object.entries(parsed.data.tools).map(([name, tool]) => ({
      name,
      state: toolState(name, tool.present, tool.exitCode),
      exitCode: tool.exitCode,
    })),
  };
}

function smartAttribute(
  table: unknown,
  match: (id: number, name: string) => boolean,
): {
  value: number | null;
  raw: number | null;
  whenFailed: string | null;
} | null {
  if (!Array.isArray(table)) return null;
  for (const entry of table) {
    const row = asRecord(entry);
    if (!row) continue;
    const id = num(row.id);
    const name = text(row.name) ?? "";
    if (id === null || !match(id, name)) continue;
    return {
      value: num(row.value),
      raw: num(asRecord(row.raw)?.value),
      whenFailed: text(row.when_failed),
    };
  }
  return null;
}

const SSD_LIFE_ATTRIBUTE =
  /Life_Left|Wearout|Wear_Leveling|Lifetime_Remain|Percent_Lifetime/i;

function diskAttention(disk: ForgeHardwareDisk, failing: string[]): string[] {
  const reasons: string[] = [];
  if (!disk.smartAvailable) reasons.push("SMART data unavailable");
  if (disk.smartPassed === false) {
    reasons.push("SMART overall health assessment failed");
  }
  const { nvme, ata } = disk;
  if (nvme) {
    if (nvme.criticalWarning !== null && nvme.criticalWarning !== 0) {
      reasons.push(
        `NVMe critical warning (0x${nvme.criticalWarning.toString(16).padStart(2, "0")})`,
      );
    }
    if (
      nvme.percentageUsed !== null &&
      nvme.percentageUsed >= NVME_WEAR_WARN_PERCENT
    ) {
      reasons.push(`NVMe wear at ${nvme.percentageUsed}%`);
    }
    if (
      nvme.availableSparePercent !== null &&
      nvme.availableSpareThresholdPercent !== null &&
      nvme.availableSparePercent < nvme.availableSpareThresholdPercent
    ) {
      reasons.push(
        `NVMe available spare ${nvme.availableSparePercent}% below threshold ${nvme.availableSpareThresholdPercent}%`,
      );
    }
    if (nvme.mediaErrors !== null && nvme.mediaErrors > 0) {
      reasons.push(`${nvme.mediaErrors} NVMe media errors`);
    }
  }
  if (ata) {
    if (ata.reallocatedSectors !== null && ata.reallocatedSectors > 0) {
      reasons.push(`${ata.reallocatedSectors} reallocated sectors`);
    }
    if (ata.pendingSectors !== null && ata.pendingSectors > 0) {
      reasons.push(`${ata.pendingSectors} pending sectors`);
    }
    if (ata.uncorrectableSectors !== null && ata.uncorrectableSectors > 0) {
      reasons.push(`${ata.uncorrectableSectors} uncorrectable sectors`);
    }
    if (
      ata.lifeRemainingPercent !== null &&
      ata.lifeRemainingPercent <= SSD_LIFE_WARN_PERCENT
    ) {
      reasons.push(`SSD life remaining ${ata.lifeRemainingPercent}%`);
    }
  }
  reasons.push(...failing);
  const limit =
    disk.kind === "hdd"
      ? HDD_TEMPERATURE_WARN_CELSIUS
      : FLASH_TEMPERATURE_WARN_CELSIUS;
  if (disk.temperatureCelsius !== null && disk.temperatureCelsius >= limit) {
    reasons.push(`Temperature ${disk.temperatureCelsius}°C`);
  }
  return reasons;
}

/**
 * One disk from `smartctl -x -j`. Never null: a device that was listed but whose
 * output is unreadable is still a disk the owner owns, so it comes back with
 * `smartAvailable: false` and whatever identity could be recovered.
 */
export function parseSmartctl(
  raw: string | null,
  fallbackDevice: string,
): ForgeHardwareDisk {
  const root = parseJson(raw);
  const smartctl = asRecord(root?.smartctl);
  const exitStatus = num(smartctl?.exit_status) ?? 0;
  const unreadable = root === null || (exitStatus & 0b11) !== 0;

  const device = asRecord(root?.device);
  const nvmeLog = asRecord(root?.nvme_smart_health_information_log);
  const attributes = asRecord(root?.ata_smart_attributes)?.table;
  const smartStatus = asRecord(root?.smart_status);
  const protocol = text(device?.protocol);
  const isNvme =
    nvmeLog !== null ||
    protocol?.toLowerCase() === "nvme" ||
    device?.type === "nvme";
  const rotation = num(root?.rotation_rate);
  const kind: ForgeHardwareDisk["kind"] = isNvme
    ? "nvme"
    : rotation !== null && rotation > 0
      ? "hdd"
      : rotation === 0
        ? "ssd"
        : "unknown";

  const namespaces = root?.nvme_namespaces;
  const namespaceCapacity = Array.isArray(namespaces)
    ? num(asRecord(asRecord(namespaces[0])?.capacity)?.bytes)
    : null;
  const smartAvailable =
    !unreadable &&
    (smartStatus !== null || nvmeLog !== null || Array.isArray(attributes));

  const attribute = (id: number) =>
    smartAttribute(attributes, (candidate) => candidate === id);
  const life = smartAttribute(attributes, (_, name) =>
    SSD_LIFE_ATTRIBUTE.test(name),
  );
  const failing: string[] = [];
  if (Array.isArray(attributes)) {
    for (const entry of attributes) {
      const row = asRecord(entry);
      const whenFailed = text(row?.when_failed);
      if (row && whenFailed) {
        failing.push(
          `${text(row.name) ?? `Attribute ${row.id}`} failing (${whenFailed})`,
        );
      }
    }
  }

  const powerOnHours =
    num(asRecord(root?.power_on_time)?.hours) ?? num(nvmeLog?.power_on_hours);
  const unitsWritten = num(nvmeLog?.data_units_written);

  const disk: ForgeHardwareDisk = {
    device: text(device?.name) ?? fallbackDevice,
    model: text(root?.model_name),
    serial: text(root?.serial_number),
    firmware: text(root?.firmware_version),
    capacityBytes:
      num(asRecord(root?.user_capacity)?.bytes) ??
      num(root?.nvme_total_capacity) ??
      namespaceCapacity,
    kind,
    protocol,
    rotationRateRpm: rotation !== null && rotation > 0 ? rotation : null,
    smartAvailable,
    smartPassed:
      smartAvailable && typeof smartStatus?.passed === "boolean"
        ? smartStatus.passed
        : null,
    temperatureCelsius:
      num(asRecord(root?.temperature)?.current) ?? num(nvmeLog?.temperature),
    powerOnHours,
    powerCycles: num(root?.power_cycle_count) ?? num(nvmeLog?.power_cycles),
    // NVMe counts thousands of 512-byte units.
    bytesWritten: unitsWritten === null ? null : unitsWritten * 512_000,
    nvme: nvmeLog
      ? {
          percentageUsed: num(nvmeLog.percentage_used),
          availableSparePercent: num(nvmeLog.available_spare),
          availableSpareThresholdPercent: num(
            nvmeLog.available_spare_threshold,
          ),
          mediaErrors: num(nvmeLog.media_errors),
          unsafeShutdowns: num(nvmeLog.unsafe_shutdowns),
          criticalWarning: num(nvmeLog.critical_warning),
        }
      : null,
    ata: Array.isArray(attributes)
      ? {
          reallocatedSectors: attribute(5)?.raw ?? null,
          pendingSectors: attribute(197)?.raw ?? null,
          uncorrectableSectors: attribute(198)?.raw ?? null,
          lifeRemainingPercent: life?.value ?? null,
        }
      : null,
    attention: [],
  };
  disk.attention = diskAttention(disk, failing);
  return disk;
}

const PLACEHOLDER =
  /^(not specified|unknown|undefined|to be filled by o\.?e\.?m\.?|default string|none|n\/a|not provided|not present|no dimm|\[empty\]|-|0+)$/i;

function meaningful(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && !PLACEHOLDER.test(trimmed) ? trimmed : null;
}

const SIZE_UNITS: Record<string, number> = {
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
};

function parseSize(value: string | undefined): number | null {
  const match = /^(\d+)\s*(kB|MB|GB|TB)$/i.exec(value?.trim() ?? "");
  if (!match) return null;
  return Number(match[1]) * (SIZE_UNITS[match[2]?.toLowerCase() ?? ""] ?? 0);
}

function parseSpeed(value: string | undefined): number | null {
  const match = /^(\d+)\s*(MT\/s|MHz)$/i.exec(value?.trim() ?? "");
  return match ? Number(match[1]) : null;
}

function parseCount(value: string | undefined): number | null {
  const match = /^\d+/.exec(value?.trim() ?? "");
  return match ? Number(match[0]) : null;
}

interface DmiBlock {
  title: string;
  fields: Map<string, string>;
}

function dmiBlocks(raw: string): DmiBlock[] {
  const blocks: DmiBlock[] = [];
  for (const chunk of raw.split(/\r?\n\r?\n/)) {
    const lines = chunk.split(/\r?\n/);
    const start = lines.findIndex((line) => line.startsWith("Handle "));
    const title = lines[start + 1]?.trim();
    if (start < 0 || !title) continue;
    const fields = new Map<string, string>();
    for (const line of lines.slice(start + 2)) {
      // Only first-level fields: deeper indentation is a list under the
      // previous key (characteristics, flags) and has no value of its own.
      if (!/^\t[^\t]/.test(line)) continue;
      const split = line.indexOf(":");
      if (split < 0) continue;
      fields.set(line.slice(1, split).trim(), line.slice(split + 1).trim());
    }
    blocks.push({ title, fields });
  }
  return blocks;
}

function memorySlot(fields: Map<string, string>): ForgeMemorySlot {
  const size = parseSize(fields.get("Size"));
  return {
    locator: meaningful(fields.get("Locator")) ?? "unknown",
    bankLocator: meaningful(fields.get("Bank Locator")),
    populated: size !== null,
    sizeBytes: size,
    type: meaningful(fields.get("Type")),
    formFactor: meaningful(fields.get("Form Factor")),
    speedMtps: parseSpeed(fields.get("Speed")),
    configuredSpeedMtps: parseSpeed(
      fields.get("Configured Memory Speed") ??
        fields.get("Configured Clock Speed"),
    ),
    manufacturer: meaningful(fields.get("Manufacturer")),
    partNumber: meaningful(fields.get("Part Number")),
    serial: meaningful(fields.get("Serial Number")),
    rank: parseCount(fields.get("Rank")),
  };
}

export function parseDmidecode(raw: string | null): {
  board: ForgeBoard | null;
  bios: ForgeBios | null;
  cpu: ForgeCpuIdentity | null;
  memory: ForgeHardwareMemory;
} {
  const blocks = raw === null ? [] : dmiBlocks(raw);
  const find = (title: string) => blocks.find((block) => block.title === title);

  const boardFields = find("Base Board Information")?.fields;
  const biosFields = find("BIOS Information")?.fields;
  const processor = blocks.find(
    (block) =>
      block.title === "Processor Information" &&
      block.fields.get("Status")?.startsWith("Populated"),
  )?.fields;

  const slots = blocks
    .filter((block) => block.title === "Memory Device")
    .map((block) => memorySlot(block.fields));
  const arrays = blocks.filter(
    (block) =>
      block.title === "Physical Memory Array" &&
      block.fields.get("Use") === "System Memory",
  );
  const capacities = arrays
    .map((block) => parseSize(block.fields.get("Maximum Capacity")))
    .filter((value): value is number => value !== null);

  const attention: string[] = [];
  for (const slot of slots) {
    if (
      slot.populated &&
      slot.speedMtps !== null &&
      slot.configuredSpeedMtps !== null &&
      slot.configuredSpeedMtps < slot.speedMtps
    ) {
      attention.push(
        `${slot.locator} runs at ${slot.configuredSpeedMtps} MT/s, rated ${slot.speedMtps} MT/s`,
      );
    }
  }

  return {
    board: boardFields
      ? {
          manufacturer: meaningful(boardFields.get("Manufacturer")),
          productName: meaningful(boardFields.get("Product Name")),
          version: meaningful(boardFields.get("Version")),
          serial: meaningful(boardFields.get("Serial Number")),
        }
      : null,
    bios: biosFields
      ? {
          vendor: meaningful(biosFields.get("Vendor")),
          version: meaningful(biosFields.get("Version")),
          releaseDate: meaningful(biosFields.get("Release Date")),
        }
      : null,
    cpu: processor
      ? {
          socket: meaningful(processor.get("Socket Designation")),
          manufacturer: meaningful(processor.get("Manufacturer")),
          model: meaningful(processor.get("Version")),
          cores: parseCount(processor.get("Core Count")),
          threads: parseCount(processor.get("Thread Count")),
          maxSpeedMhz: parseSpeed(processor.get("Max Speed")),
          currentSpeedMhz: parseSpeed(processor.get("Current Speed")),
        }
      : null,
    memory: {
      totalBytes: slots.reduce((sum, slot) => sum + (slot.sizeBytes ?? 0), 0),
      maxCapacityBytes:
        capacities.length > 0
          ? capacities.reduce((sum, value) => sum + value, 0)
          : null,
      slots,
      attention,
    },
  };
}

const UPS_ATTENTION: Record<string, string> = {
  OB: "Running on battery",
  LB: "Battery low",
  RB: "Battery needs replacing",
  OVER: "Overloaded",
  ALARM: "UPS alarm",
  FSD: "Forced shutdown in progress",
};

/** `upsc <ups>` output, or null when it holds neither a status nor a charge. */
export function parseUps(name: string, raw: string): ForgeUps | null {
  const values = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const split = line.indexOf(":");
    if (split > 0) {
      values.set(line.slice(0, split).trim(), line.slice(split + 1).trim());
    }
  }
  const status = (values.get("ups.status") ?? "").split(/\s+/).filter(Boolean);
  const charge = values.get("battery.charge");
  if (status.length === 0 && charge === undefined) return null;
  const numeric = (key: string): number | null => {
    const value = Number(values.get(key));
    return values.has(key) && Number.isFinite(value) ? value : null;
  };
  return {
    name,
    manufacturer: meaningful(values.get("ups.mfr") ?? values.get("device.mfr")),
    model: meaningful(values.get("ups.model") ?? values.get("device.model")),
    serial: meaningful(values.get("ups.serial") ?? values.get("device.serial")),
    status,
    onBattery: status.includes("OB"),
    chargePercent: numeric("battery.charge"),
    runtimeSeconds: numeric("battery.runtime"),
    loadPercent: numeric("ups.load"),
    attention: status.flatMap((token) => UPS_ATTENTION[token] ?? []),
  };
}

const GPU_CLASSES = new Set([
  "VGA compatible controller",
  "3D controller",
  "Display controller",
]);

/** `lspci -mm`: only display-class devices. */
export function parseLspci(raw: string | null): ForgeGpu[] {
  const gpus: ForgeGpu[] = [];
  for (const line of (raw ?? "").split(/\r?\n/)) {
    const match = /^(\S+)\s+"([^"]*)"\s+"([^"]*)"\s+"([^"]*)"/.exec(line);
    if (!match) continue;
    const [, slot, kind, vendor, model] = match;
    if (slot === undefined || kind === undefined || !GPU_CLASSES.has(kind)) {
      continue;
    }
    gpus.push({
      slot,
      vendor: text(vendor),
      model: text(model),
      kind,
    });
  }
  return gpus;
}

export interface NicReaderOptions {
  root?: string;
  readDir?: (path: string) => Promise<string[]>;
  readValue?: (path: string) => Promise<string>;
  readLink?: (path: string) => Promise<string>;
}

/**
 * Physical NICs from sysfs. An interface is physical when it has a `device`
 * directory, which is what excludes lo, bridges, veths and tailscale0.
 */
export async function readNics(
  options: NicReaderOptions = {},
): Promise<ForgeHardwareNic[]> {
  const root = options.root ?? NET_ROOT;
  const readDir = options.readDir ?? ((path) => readdir(path));
  const readValue =
    options.readValue ??
    (async (path) => (await readFile(path, "utf8")).trim());
  const readLink = options.readLink ?? ((path) => readlink(path));
  const optional = async (path: string): Promise<string | null> =>
    readValue(path).then(
      (value) => value.trim(),
      () => null,
    );

  const names = (await readDir(root).catch(() => [] as string[])).sort();
  const nics: ForgeHardwareNic[] = [];
  for (const name of names) {
    const base = `${root}/${name}`;
    if (
      !(await readDir(`${base}/device`).then(
        () => true,
        () => false,
      ))
    ) {
      continue;
    }
    const address = await optional(`${base}/address`);
    const speed = Number(await optional(`${base}/speed`));
    const driver = await readLink(`${base}/device/driver`).then(
      (target) => basename(target),
      () => null,
    );
    nics.push({
      name,
      driver,
      macAddress:
        address && address !== "00:00:00:00:00:00"
          ? address.toLowerCase()
          : null,
      speedMbps: Number.isFinite(speed) && speed > 0 ? speed : null,
      state: await optional(`${base}/operstate`),
    });
  }
  return nics;
}

function sanitizedDeviceName(device: string): string {
  return device.replace(/^\/dev\//, "").replaceAll("/", "_");
}

function scanDevices(raw: string | null): string[] {
  const devices = asRecord(parseJson(raw))?.devices;
  if (!Array.isArray(devices)) return [];
  return devices.flatMap((entry) => {
    const name = text(asRecord(entry)?.name);
    return name ? [name] : [];
  });
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

export function buildHardwareSnapshot(input: {
  files: HardwareFiles;
  nics: ForgeHardwareNic[];
  now: Date;
  staleAfterMs?: number;
}): ForgeHardwareSnapshot {
  const { files } = input;
  const { collectedAt, tools } = parseCollected(files.collected);

  const diskFiles = new Map(Object.entries(files.smartctl));
  const disks: ForgeHardwareDisk[] = [];
  for (const device of scanDevices(files.smartctlScan)) {
    const key = sanitizedDeviceName(device);
    disks.push(parseSmartctl(diskFiles.get(key) ?? null, device));
    diskFiles.delete(key);
  }
  for (const [key, raw] of diskFiles) {
    disks.push(parseSmartctl(raw, `/dev/${key}`));
  }
  disks.sort((a, b) => naturalCompare(a.device, b.device));

  const dmi = parseDmidecode(files.dmidecode);
  const ups = Object.entries(files.upsc)
    .flatMap(([name, raw]) => parseUps(name, raw) ?? [])
    .sort((a, b) => a.name.localeCompare(b.name));

  const ageMs =
    collectedAt === null
      ? null
      : Math.max(0, input.now.getTime() - new Date(collectedAt).getTime());
  const limit = input.staleAfterMs ?? STALE_AFTER_MS;
  const stale =
    ageMs === null
      ? {
          stale: true,
          ageSeconds: null,
          reason: "The hardware collector has not produced output",
        }
      : {
          stale: ageMs > limit,
          ageSeconds: Math.round(ageMs / 1000),
          reason:
            ageMs > limit
              ? `Last collected ${Math.round(ageMs / 60_000)} minutes ago`
              : null,
        };

  return forgeHardwareSnapshotSchema.parse({
    collectedAt,
    stale,
    disks,
    memory: dmi.memory,
    board: dmi.board,
    bios: dmi.bios,
    cpu: dmi.cpu,
    ups,
    nics: input.nics,
    gpus: parseLspci(files.lspci),
    tools,
  });
}

export interface HardwareReaderOptions {
  dir?: string;
  nics?: NicReaderOptions;
  now?: () => Date;
  staleAfterMs?: number;
  readDir?: (path: string) => Promise<string[]>;
  readText?: (path: string) => Promise<string>;
}

const SMARTCTL_FILE = /^smartctl-(.+)\.json$/;
const UPSC_FILE = /^upsc-(.+)\.txt$/;

export async function readHardwareFiles(
  options: Pick<HardwareReaderOptions, "dir" | "readDir" | "readText"> = {},
): Promise<HardwareFiles> {
  const dir = options.dir ?? HARDWARE_DIR;
  const readDir = options.readDir ?? ((path) => readdir(path));
  const readText = options.readText ?? ((path) => readFile(path, "utf8"));
  const optional = (name: string): Promise<string | null> =>
    readText(`${dir}/${name}`).then(
      (value) => value,
      () => null,
    );

  const names = await readDir(dir).catch(() => [] as string[]);
  const files: HardwareFiles = {
    collected: await optional("collected.json"),
    smartctlScan: await optional("smartctl-scan.json"),
    smartctl: {},
    dmidecode: await optional("dmidecode.txt"),
    upsc: {},
    lspci: await optional("lspci.txt"),
  };
  for (const name of names) {
    const smart = SMARTCTL_FILE.exec(name)?.[1];
    if (smart && smart !== "scan") {
      const raw = await optional(name);
      if (raw !== null) files.smartctl[smart] = raw;
      continue;
    }
    const upsName = UPSC_FILE.exec(name)?.[1];
    if (upsName) {
      const raw = await optional(name);
      if (raw !== null) files.upsc[upsName] = raw;
    }
  }
  return files;
}

/** What `GET /hardware` serves: the collector's directory plus live sysfs NICs. */
export async function readHardware(
  options: HardwareReaderOptions = {},
): Promise<ForgeHardwareSnapshot> {
  const [files, nics] = await Promise.all([
    readHardwareFiles(options),
    readNics(options.nics),
  ]);
  return buildHardwareSnapshot({
    files,
    nics,
    now: options.now?.() ?? new Date(),
    staleAfterMs: options.staleAfterMs,
  });
}
