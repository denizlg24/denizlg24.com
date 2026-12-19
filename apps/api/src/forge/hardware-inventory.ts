import type {
  ForgeHardwareComponentKind,
  ForgeHardwareComponentValue,
  ForgeHardwareEventKind,
  ForgeHardwareSnapshot,
} from "@repo/schemas/cloud";

export interface HardwareComponent {
  kind: ForgeHardwareComponentKind;
  key: string;
  label: string;
  value: ForgeHardwareComponentValue;
}

export interface StoredHardwareComponent extends HardwareComponent {
  removedAt: Date | null;
}

export interface HardwareChangeEvent {
  kind: ForgeHardwareEventKind;
  componentKind: ForgeHardwareComponentKind;
  componentKey: string;
  label: string;
  detail: string;
}

export interface InventoryDiff {
  /** Everything currently present: upserted, clearing any `removedAt`. */
  present: HardwareComponent[];
  removed: { kind: ForgeHardwareComponentKind; key: string }[];
  events: HardwareChangeEvent[];
}

function gibibytes(bytes: number | null): string {
  return bytes === null ? "?" : `${Math.round(bytes / 1024 ** 3)} GB`;
}

/**
 * The parts a snapshot names, each with an identity that survives a reboot and
 * a value of only the fields that mean "this is a different part". Device
 * letters, link state and every health reading are left out on purpose: they
 * move without anything being swapped.
 */
export function hardwareComponents(
  snapshot: ForgeHardwareSnapshot,
): HardwareComponent[] {
  const components: HardwareComponent[] = [];

  for (const disk of snapshot.disks) {
    components.push({
      kind: "disk",
      key: disk.serial ?? `${disk.model ?? "unknown"}@${disk.device}`,
      label: `${disk.model ?? "Disk"} ${gibibytes(disk.capacityBytes)} (${disk.device})`,
      value: {
        model: disk.model,
        serial: disk.serial,
        firmware: disk.firmware,
        capacityBytes: disk.capacityBytes,
        type: disk.kind,
      },
    });
  }

  for (const slot of snapshot.memory.slots) {
    if (!slot.populated) continue;
    components.push({
      kind: "dimm",
      key: slot.locator,
      label:
        `${slot.locator} ${gibibytes(slot.sizeBytes)} ${slot.partNumber ?? ""}`.trim(),
      value: {
        sizeBytes: slot.sizeBytes,
        partNumber: slot.partNumber,
        serial: slot.serial,
        manufacturer: slot.manufacturer,
        type: slot.type,
        speedMtps: slot.speedMtps,
        configuredSpeedMtps: slot.configuredSpeedMtps,
      },
    });
  }

  if (snapshot.board) {
    components.push({
      kind: "board",
      key: "board",
      label: [snapshot.board.manufacturer, snapshot.board.productName]
        .filter(Boolean)
        .join(" "),
      value: { ...snapshot.board },
    });
  }
  if (snapshot.bios) {
    components.push({
      kind: "bios",
      key: "bios",
      label: [snapshot.bios.vendor, snapshot.bios.version]
        .filter(Boolean)
        .join(" "),
      value: { ...snapshot.bios },
    });
  }
  if (snapshot.cpu) {
    components.push({
      kind: "cpu",
      key: snapshot.cpu.socket ?? "cpu",
      label: snapshot.cpu.model ?? "CPU",
      value: {
        model: snapshot.cpu.model,
        manufacturer: snapshot.cpu.manufacturer,
        cores: snapshot.cpu.cores,
        threads: snapshot.cpu.threads,
      },
    });
  }
  for (const ups of snapshot.ups) {
    components.push({
      kind: "ups",
      key: ups.name,
      label: ups.model ?? ups.name,
      value: {
        manufacturer: ups.manufacturer,
        model: ups.model,
        serial: ups.serial,
      },
    });
  }
  for (const nic of snapshot.nics) {
    components.push({
      kind: "nic",
      key: nic.macAddress ?? nic.name,
      label: `${nic.name}${nic.driver ? ` (${nic.driver})` : ""}`,
      value: { name: nic.name, driver: nic.driver, macAddress: nic.macAddress },
    });
  }
  for (const gpu of snapshot.gpus) {
    components.push({
      kind: "gpu",
      key: gpu.slot,
      label: [gpu.vendor, gpu.model].filter(Boolean).join(" "),
      value: { vendor: gpu.vendor, model: gpu.model },
    });
  }
  return components;
}

/**
 * Which kinds this snapshot is entitled to say anything absent about. A
 * collector that is missing a tool, or whose run failed, reports nothing for
 * what that tool covers — which must not read as every disk being pulled.
 */
export function observedKinds(
  snapshot: ForgeHardwareSnapshot,
): Set<ForgeHardwareComponentKind> {
  const ok = (name: string) =>
    snapshot.tools.some((tool) => tool.name === name && tool.state === "ok");
  const observed = new Set<ForgeHardwareComponentKind>(["nic"]);
  if (ok("smartctl-scan")) observed.add("disk");
  if (ok("dmidecode")) {
    for (const kind of ["dimm", "board", "bios", "cpu"] as const) {
      observed.add(kind);
    }
  }
  if (ok("upsc-list")) observed.add("ups");
  if (ok("lspci")) observed.add("gpu");
  return observed;
}

function describeChanges(
  before: HardwareComponent["value"],
  after: HardwareComponent["value"],
): string {
  const fields = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changes: string[] = [];
  for (const field of [...fields].sort()) {
    const was = before[field] ?? null;
    const now = after[field] ?? null;
    if (was !== now)
      changes.push(`${field}: ${was ?? "none"} → ${now ?? "none"}`);
  }
  return changes.join("; ");
}

/**
 * Compares what is stored with what the host reports now.
 *
 * An empty store is a baseline, not a build-out: the first snapshot is recorded
 * without events. After that a part is added when it has no row or its row was
 * removed, removed when its row is live and the part is gone from a kind the
 * snapshot observes, and changed when any identity field differs.
 */
export function diffInventory(input: {
  stored: StoredHardwareComponent[];
  current: HardwareComponent[];
  observed: Set<ForgeHardwareComponentKind>;
}): InventoryDiff {
  const baseline = input.stored.length === 0;
  const storedByKey = new Map(
    input.stored.map((row) => [`${row.kind}\u0000${row.key}`, row]),
  );
  const seen = new Set<string>();
  const events: HardwareChangeEvent[] = [];

  for (const part of input.current) {
    const id = `${part.kind}\u0000${part.key}`;
    seen.add(id);
    if (baseline) continue;
    const previous = storedByKey.get(id);
    if (!previous || previous.removedAt !== null) {
      events.push({
        kind: "added",
        componentKind: part.kind,
        componentKey: part.key,
        label: part.label,
        detail: previous ? `${part.label} (returned)` : part.label,
      });
      continue;
    }
    const detail = describeChanges(previous.value, part.value);
    if (detail !== "") {
      events.push({
        kind: "changed",
        componentKind: part.kind,
        componentKey: part.key,
        label: part.label,
        detail,
      });
    }
  }

  const removed: InventoryDiff["removed"] = [];
  for (const row of input.stored) {
    const id = `${row.kind}\u0000${row.key}`;
    if (seen.has(id) || row.removedAt !== null) continue;
    if (!input.observed.has(row.kind)) continue;
    removed.push({ kind: row.kind, key: row.key });
    events.push({
      kind: "removed",
      componentKind: row.kind,
      componentKey: row.key,
      label: row.label,
      detail: row.label,
    });
  }

  return { present: input.current, removed, events };
}
