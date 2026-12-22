import { z } from "zod";

import { cloudDateTimeSchema } from "./common";

/**
 * Hardware inventory and health for the Forge host.
 *
 * Every field a collector might not be able to supply is nullable with a
 * default, and every list defaults to empty: the agent ships behind a manual
 * approval gate, so a snapshot from an older agent has to parse rather than
 * blank the Hardware page.
 */

export const FORGE_DISK_KINDS = ["ssd", "hdd", "nvme", "unknown"] as const;
export const forgeDiskKindSchema = z.enum(FORGE_DISK_KINDS);
export type ForgeDiskKind = z.infer<typeof forgeDiskKindSchema>;

export const forgeDiskNvmeSchema = z.object({
  percentageUsed: z.number().nullable().default(null),
  availableSparePercent: z.number().nullable().default(null),
  availableSpareThresholdPercent: z.number().nullable().default(null),
  mediaErrors: z.number().nullable().default(null),
  unsafeShutdowns: z.number().nullable().default(null),
  criticalWarning: z.number().nullable().default(null),
});
export type ForgeDiskNvme = z.infer<typeof forgeDiskNvmeSchema>;

export const forgeDiskAtaSchema = z.object({
  reallocatedSectors: z.number().nullable().default(null),
  pendingSectors: z.number().nullable().default(null),
  uncorrectableSectors: z.number().nullable().default(null),
  /** Normalised 0-100 remaining life from an SSD wear attribute, 100 = new. */
  lifeRemainingPercent: z.number().nullable().default(null),
});
export type ForgeDiskAta = z.infer<typeof forgeDiskAtaSchema>;

export const forgeHardwareDiskSchema = z.object({
  device: z.string(),
  model: z.string().nullable().default(null),
  serial: z.string().nullable().default(null),
  firmware: z.string().nullable().default(null),
  capacityBytes: z.number().nullable().default(null),
  kind: forgeDiskKindSchema.default("unknown"),
  protocol: z.string().nullable().default(null),
  rotationRateRpm: z.number().nullable().default(null),
  /** False when smartctl could not read the device at all. */
  smartAvailable: z.boolean().default(false),
  smartPassed: z.boolean().nullable().default(null),
  temperatureCelsius: z.number().nullable().default(null),
  powerOnHours: z.number().nullable().default(null),
  powerCycles: z.number().nullable().default(null),
  bytesWritten: z.number().nullable().default(null),
  nvme: forgeDiskNvmeSchema.nullable().default(null),
  ata: forgeDiskAtaSchema.nullable().default(null),
  /** Plain-language reasons this disk needs looking at; empty means healthy. */
  attention: z.array(z.string()).default([]),
});
export type ForgeHardwareDisk = z.infer<typeof forgeHardwareDiskSchema>;

export const forgeMemorySlotSchema = z.object({
  locator: z.string(),
  bankLocator: z.string().nullable().default(null),
  populated: z.boolean(),
  sizeBytes: z.number().nullable().default(null),
  type: z.string().nullable().default(null),
  formFactor: z.string().nullable().default(null),
  /** Rated speed, MT/s. */
  speedMtps: z.number().nullable().default(null),
  configuredSpeedMtps: z.number().nullable().default(null),
  manufacturer: z.string().nullable().default(null),
  partNumber: z.string().nullable().default(null),
  serial: z.string().nullable().default(null),
  rank: z.number().nullable().default(null),
});
export type ForgeMemorySlot = z.infer<typeof forgeMemorySlotSchema>;

export const forgeHardwareMemorySchema = z.object({
  totalBytes: z.number().default(0),
  maxCapacityBytes: z.number().nullable().default(null),
  slots: z.array(forgeMemorySlotSchema).default([]),
  attention: z.array(z.string()).default([]),
});
export type ForgeHardwareMemory = z.infer<typeof forgeHardwareMemorySchema>;

export const forgeBoardSchema = z.object({
  manufacturer: z.string().nullable().default(null),
  productName: z.string().nullable().default(null),
  version: z.string().nullable().default(null),
  serial: z.string().nullable().default(null),
});
export type ForgeBoard = z.infer<typeof forgeBoardSchema>;

export const forgeBiosSchema = z.object({
  vendor: z.string().nullable().default(null),
  version: z.string().nullable().default(null),
  releaseDate: z.string().nullable().default(null),
});
export type ForgeBios = z.infer<typeof forgeBiosSchema>;

export const forgeCpuIdentitySchema = z.object({
  socket: z.string().nullable().default(null),
  manufacturer: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  cores: z.number().nullable().default(null),
  threads: z.number().nullable().default(null),
  maxSpeedMhz: z.number().nullable().default(null),
  currentSpeedMhz: z.number().nullable().default(null),
});
export type ForgeCpuIdentity = z.infer<typeof forgeCpuIdentitySchema>;

export const forgeUpsSchema = z.object({
  name: z.string(),
  manufacturer: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  serial: z.string().nullable().default(null),
  /** NUT's raw `ups.status` tokens, e.g. `["OL", "CHRG"]`. */
  status: z.array(z.string()).default([]),
  onBattery: z.boolean().default(false),
  chargePercent: z.number().nullable().default(null),
  runtimeSeconds: z.number().nullable().default(null),
  loadPercent: z.number().nullable().default(null),
  attention: z.array(z.string()).default([]),
});
export type ForgeUps = z.infer<typeof forgeUpsSchema>;

export const forgeHardwareNicSchema = z.object({
  name: z.string(),
  driver: z.string().nullable().default(null),
  macAddress: z.string().nullable().default(null),
  /** Negotiated link speed, Mb/s; null while the link is down. */
  speedMbps: z.number().nullable().default(null),
  state: z.string().nullable().default(null),
});
export type ForgeHardwareNic = z.infer<typeof forgeHardwareNicSchema>;

export const forgeGpuSchema = z.object({
  slot: z.string(),
  vendor: z.string().nullable().default(null),
  model: z.string().nullable().default(null),
  kind: z.string().nullable().default(null),
});
export type ForgeGpu = z.infer<typeof forgeGpuSchema>;

export const FORGE_HARDWARE_TOOL_STATES = ["ok", "failed", "missing"] as const;

export const forgeHardwareToolSchema = z.object({
  name: z.string(),
  state: z.enum(FORGE_HARDWARE_TOOL_STATES),
  exitCode: z.number().nullable().default(null),
});
export type ForgeHardwareTool = z.infer<typeof forgeHardwareToolSchema>;

export const forgeHardwareStaleSchema = z.object({
  stale: z.boolean().default(false),
  ageSeconds: z.number().nullable().default(null),
  reason: z.string().nullable().default(null),
});
export type ForgeHardwareStale = z.infer<typeof forgeHardwareStaleSchema>;

export const forgeHardwareSnapshotSchema = z.object({
  collectedAt: cloudDateTimeSchema.nullable().default(null),
  stale: forgeHardwareStaleSchema.default({
    stale: false,
    ageSeconds: null,
    reason: null,
  }),
  disks: z.array(forgeHardwareDiskSchema).default([]),
  memory: forgeHardwareMemorySchema.default({
    totalBytes: 0,
    maxCapacityBytes: null,
    slots: [],
    attention: [],
  }),
  board: forgeBoardSchema.nullable().default(null),
  bios: forgeBiosSchema.nullable().default(null),
  cpu: forgeCpuIdentitySchema.nullable().default(null),
  ups: z.array(forgeUpsSchema).default([]),
  nics: z.array(forgeHardwareNicSchema).default([]),
  gpus: z.array(forgeGpuSchema).default([]),
  tools: z.array(forgeHardwareToolSchema).default([]),
});
export type ForgeHardwareSnapshot = z.infer<typeof forgeHardwareSnapshotSchema>;

export const FORGE_HARDWARE_COMPONENT_KINDS = [
  "disk",
  "dimm",
  "board",
  "bios",
  "cpu",
  "ups",
  "nic",
  "gpu",
] as const;
export const forgeHardwareComponentKindSchema = z.enum(
  FORGE_HARDWARE_COMPONENT_KINDS,
);
export type ForgeHardwareComponentKind = z.infer<
  typeof forgeHardwareComponentKindSchema
>;

export const FORGE_HARDWARE_EVENT_KINDS = [
  "added",
  "removed",
  "changed",
] as const;
export const forgeHardwareEventKindSchema = z.enum(FORGE_HARDWARE_EVENT_KINDS);
export type ForgeHardwareEventKind = z.infer<
  typeof forgeHardwareEventKindSchema
>;

/** The stable identity-bearing fields of a component; volatile readings are not in here. */
export const forgeHardwareComponentValueSchema = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()]),
);
export type ForgeHardwareComponentValue = z.infer<
  typeof forgeHardwareComponentValueSchema
>;

export const forgeHardwareInventoryItemSchema = z.object({
  kind: forgeHardwareComponentKindSchema,
  key: z.string(),
  label: z.string(),
  firstSeenAt: cloudDateTimeSchema,
  lastSeenAt: cloudDateTimeSchema,
  removedAt: cloudDateTimeSchema.nullable(),
  value: forgeHardwareComponentValueSchema,
});
export type ForgeHardwareInventoryItem = z.infer<
  typeof forgeHardwareInventoryItemSchema
>;

export const forgeHardwareEventSchema = z.object({
  id: z.uuid(),
  at: cloudDateTimeSchema,
  kind: forgeHardwareEventKindSchema,
  componentKind: forgeHardwareComponentKindSchema,
  componentKey: z.string(),
  label: z.string(),
  detail: z.string(),
});
export type ForgeHardwareEvent = z.infer<typeof forgeHardwareEventSchema>;

export const forgeHardwareOverviewSchema = z.object({
  snapshot: forgeHardwareSnapshotSchema.nullable(),
  /** Why there is no snapshot (agent unreachable, bad payload); null when there is one. */
  error: z.string().nullable(),
  /** Components currently present, then those removed, each with first-seen time. */
  inventory: z.array(forgeHardwareInventoryItemSchema),
  /** Newest first, at most 200. */
  events: z.array(forgeHardwareEventSchema),
});
export type ForgeHardwareOverview = z.infer<typeof forgeHardwareOverviewSchema>;
