import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { VivadoOverview } from "@repo/schemas/cloud";
import type { Paths, VivadoConfig } from "./config";
import { type Containers, DESKTOP_CONTAINER } from "./containers";
import { isMissing } from "./files";
import { installedVersion } from "./installation";
import type { Jobs } from "./jobs";
import type { Queue } from "./queue";
import type { JobStore } from "./store";

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/** The first feature to lapse. A permanent licence names no date. */
export function licenseExpiry(text: string): Date | null {
  let earliest: Date | null = null;
  for (const match of text.matchAll(
    /^\s*(?:INCREMENT|FEATURE)\s+\S+\s+\S+\s+\S+\s+(\d{1,2})-([a-z]{3})-(\d{4})\b/gim,
  )) {
    const month = MONTHS.indexOf((match[2] ?? "").toLowerCase());
    const year = Number(match[3]);
    // FlexNet writes "1-jan-0" and similar for a permanent feature.
    if (month < 0 || year < 1990) continue;
    // Valid through the end of the named day.
    const date = new Date(Date.UTC(year, month, Number(match[1]) + 1));
    if (!earliest || date < earliest) earliest = date;
  }
  return earliest;
}

async function readOptional(path: string): Promise<string | null> {
  return readFile(path, "utf8").catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
}

export class Workstation {
  constructor(
    private readonly options: {
      config: VivadoConfig;
      paths: Paths;
      store: JobStore;
      queue: Queue;
      jobs: Jobs;
      containers: Containers;
    },
  ) {}

  private license(): Promise<string | null> {
    return readOptional(join(this.options.paths.licenses, "Xilinx.lic"));
  }

  async ready(): Promise<boolean> {
    return (
      installedVersion(this.options.config.toolsRoot) !== null &&
      (await this.license()) !== null
    );
  }

  private async memory(): Promise<VivadoOverview["memory"]> {
    const { cgroupRoot, slice } = this.options.config;
    const at = (name: string) => readOptional(join(cgroupRoot, slice, name));
    const [current, limit, detail] = await Promise.all([
      at("memory.current"),
      at("memory.max"),
      at("memory.stat"),
    ]);
    if (current === null) return null;
    // Page cache the kernel can drop is not memory a job is short of.
    const cache = Number(/^inactive_file (\d+)$/m.exec(detail ?? "")?.[1] ?? 0);
    const limitBytes = Number(limit);
    return {
      usedBytes: Math.max(0, Number(current) - cache),
      limitBytes:
        Number.isSafeInteger(limitBytes) && limitBytes > 0 ? limitBytes : null,
    };
  }

  async overview(): Promise<VivadoOverview> {
    const { config, store, queue, jobs, containers } = this.options;
    const version = installedVersion(config.toolsRoot);
    const [license, disk, memory, desktop] = await Promise.all([
      this.license(),
      jobs.disk(),
      this.memory(),
      containers.state(DESKTOP_CONTAINER).catch(() => null),
    ]);
    const running = store.running();
    return {
      version,
      installed: version !== null,
      license: {
        present: license !== null,
        expiresAt: license
          ? (licenseExpiry(license)?.toISOString() ?? null)
          : null,
      },
      queue: {
        paused: queue.paused,
        queued: store.queued().length,
        running: running ? store.view(running) : null,
      },
      disk,
      memory,
      desktopRunning: desktop?.running ?? false,
    };
  }
}
