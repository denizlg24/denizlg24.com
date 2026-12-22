import type { Database } from "@repo/cloud-core";
import {
  forgeHardwareEvents,
  forgeHardwareInventory,
} from "@repo/cloud-core/db/schema";
import {
  type ForgeHardwareEvent,
  type ForgeHardwareInventoryItem,
  type ForgeHardwareOverview,
  type ForgeHardwareSnapshot,
  forgeHardwareSnapshotSchema,
} from "@repo/schemas/cloud";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";

import type { DeployAgentProxy } from "../deploy/proxy";
import {
  diffInventory,
  hardwareComponents,
  observedKinds,
  type StoredHardwareComponent,
} from "./hardware-inventory";

const POLL_INTERVAL_MS = 10 * 60 * 1000;
export const HARDWARE_EVENT_LIMIT = 200;

export interface ForgeHardwareMonitorOptions {
  db: Database;
  deployAgent: DeployAgentProxy | null;
  intervalMs?: number;
  now?: () => Date;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Polls the agent's `/hardware` and keeps a history of what changed.
 *
 * Separate from `ForgeMonitor` because it runs on a ten-minute clock against a
 * file the host rewrites every ten minutes, not the 30-second telemetry loop,
 * and because its failure must never cost the host charts anything.
 */
export class ForgeHardwareMonitor {
  readonly #options: ForgeHardwareMonitorOptions;
  readonly #intervalMs: number;
  #timer: ReturnType<typeof setInterval> | null = null;
  #running: Promise<void> | null = null;
  #snapshot: ForgeHardwareSnapshot | null = null;
  #error: string | null = null;
  #polled = false;

  constructor(options: ForgeHardwareMonitorOptions) {
    this.#options = options;
    this.#intervalMs = options.intervalMs ?? POLL_INTERVAL_MS;
  }

  async start(): Promise<void> {
    if (this.#timer) return;
    await this.poll().catch((error) => {
      console.error("[forge-hardware] Initial poll failed", error);
    });
    this.#timer = setInterval(() => {
      void this.poll().catch((error) => {
        console.error("[forge-hardware] Poll failed", error);
      });
    }, this.#intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = null;
  }

  poll(): Promise<void> {
    this.#running ??= this.#pollOnce().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async overview(): Promise<ForgeHardwareOverview> {
    if (!this.#polled) await this.poll().catch(() => undefined);
    const [inventory, events] = await Promise.all([
      this.#inventory(),
      this.#events(),
    ]);
    return {
      snapshot: this.#snapshot,
      error: this.#error,
      inventory,
      events,
    };
  }

  async #fetch(): Promise<ForgeHardwareSnapshot> {
    if (!this.#options.deployAgent) {
      throw new Error("The Forge deploy agent is not configured");
    }
    const response = await this.#options.deployAgent.json<unknown>(
      "/hardware",
      { method: "GET" },
    );
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Forge deploy agent returned ${response.status}`);
    }
    return z
      .object({ snapshot: forgeHardwareSnapshotSchema })
      .parse(response.body).snapshot;
  }

  async #pollOnce(): Promise<void> {
    try {
      const snapshot = await this.#fetch();
      this.#snapshot = snapshot;
      this.#error = null;
      await this.#record(snapshot);
    } catch (error) {
      this.#error = describe(error);
      throw error;
    } finally {
      this.#polled = true;
    }
  }

  async #record(snapshot: ForgeHardwareSnapshot): Promise<void> {
    const at = this.#options.now?.() ?? new Date();
    await this.#options.db.transaction(async (tx) => {
      const rows = await tx.select().from(forgeHardwareInventory);
      const stored: StoredHardwareComponent[] = rows.map((row) => ({
        kind: row.kind,
        key: row.key,
        label: row.label,
        value: row.value,
        removedAt: row.removedAt,
      }));
      const diff = diffInventory({
        stored,
        current: hardwareComponents(snapshot),
        observed: observedKinds(snapshot),
      });

      for (const part of diff.present) {
        await tx
          .insert(forgeHardwareInventory)
          .values({
            kind: part.kind,
            key: part.key,
            label: part.label,
            value: part.value,
            firstSeenAt: at,
            lastSeenAt: at,
          })
          .onConflictDoUpdate({
            target: [forgeHardwareInventory.kind, forgeHardwareInventory.key],
            set: {
              label: part.label,
              value: part.value,
              lastSeenAt: at,
              removedAt: null,
            },
          });
      }
      for (const gone of diff.removed) {
        await tx
          .update(forgeHardwareInventory)
          .set({ removedAt: at })
          .where(
            and(
              eq(forgeHardwareInventory.kind, gone.kind),
              eq(forgeHardwareInventory.key, gone.key),
            ),
          );
      }
      if (diff.events.length > 0) {
        await tx
          .insert(forgeHardwareEvents)
          .values(diff.events.map((event) => ({ ...event, at })));
      }
    });
  }

  async #inventory(): Promise<ForgeHardwareInventoryItem[]> {
    const rows = await this.#options.db
      .select()
      .from(forgeHardwareInventory)
      .orderBy(
        sql`${forgeHardwareInventory.removedAt} is not null`,
        asc(forgeHardwareInventory.kind),
        asc(forgeHardwareInventory.key),
      );
    return rows.map((row) => ({
      kind: row.kind,
      key: row.key,
      label: row.label,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      removedAt: row.removedAt?.toISOString() ?? null,
      value: row.value,
    }));
  }

  async #events(): Promise<ForgeHardwareEvent[]> {
    const rows = await this.#options.db
      .select()
      .from(forgeHardwareEvents)
      .orderBy(desc(forgeHardwareEvents.at), desc(forgeHardwareEvents.id))
      .limit(HARDWARE_EVENT_LIMIT);
    return rows.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      kind: row.kind,
      componentKind: row.componentKind,
      label: row.label,
      componentKey: row.componentKey,
      detail: row.detail,
    }));
  }
}
