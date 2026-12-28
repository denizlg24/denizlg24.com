import type { SobraAlertKind } from "@repo/schemas/sobra";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  alerts,
  type MemberRow,
  type PushDeviceRow,
  pushDeliveries,
  pushDevices,
} from "@/db/schema";
import { hourIn } from "@/lib/money/dates";
import { sendApns } from "./apns";
import { sendFcm } from "./fcm";
import type { PushMessage, PushResult, Send } from "./send";
import { sendWeb } from "./web";

const SENDERS: Record<PushDeviceRow["platform"], Send> = {
  ios: sendApns,
  android: sendFcm,
  web: sendWeb,
};

const WAKES = 8;
const SLEEPS = 22;
const MAX_TRIES = 3;

function wanted(member: MemberRow, kind: string): boolean {
  const group: Record<SobraAlertKind, boolean> = {
    budget_near: member.pushBudgets,
    budget_over: member.pushBudgets,
    budget_forecast: member.pushBudgets,
    bill_due: member.pushBills,
    bill_changed: member.pushBills,
    bank_expiring: member.pushBanks,
    bank_expired: member.pushBanks,
    bank_ready: member.pushBanks,
    bank_request: member.pushBanks,
  };
  return kind in group && group[kind as SobraAlertKind];
}

async function sendTo(
  device: PushDeviceRow,
  message: PushMessage & { severity: number },
): Promise<PushResult> {
  const result = await SENDERS[device.platform](device, message).catch(
    (error: unknown): PushResult => ({
      outcome: "failed",
      detail: error instanceof Error ? error.message.slice(0, 300) : null,
    }),
  );
  await db.insert(pushDeliveries).values({
    alertId: message.id,
    platform: device.platform,
    severity: message.severity,
    ...result,
  });
  if (result.outcome === "gone") {
    await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
  }
  return result;
}

/**
 * Pushes what has not been pushed at this severity. Overnight ones wait for
 * the morning, by when some have resolved and never go out.
 */
export async function deliver(member: MemberRow, now = new Date()) {
  const hour = hourIn(member.timezone, now);
  const asleep = hour < WAKES || hour >= SLEEPS;
  if (asleep && process.env.SOBRA_PUSH_ANY_HOUR !== "1") return;
  const waiting = await db
    .select()
    .from(alerts)
    .where(
      and(
        eq(alerts.subject, member.subject),
        isNull(alerts.resolvedAt),
        isNull(alerts.readAt),
        gt(alerts.severity, alerts.pushedSeverity),
      ),
    )
    .orderBy(alerts.createdAt);
  if (waiting.length === 0) return;
  const devices = await db
    .select()
    .from(pushDevices)
    .where(eq(pushDevices.subject, member.subject));

  for (const alert of waiting) {
    const results = wanted(member, alert.kind)
      ? await Promise.all(devices.map((device) => sendTo(device, alert)))
      : [];
    const failed =
      results.length > 0 &&
      results.every((result) => result.outcome === "failed");
    if (failed) {
      const [tries] = await db
        .select({ value: count() })
        .from(pushDeliveries)
        .where(
          and(
            eq(pushDeliveries.alertId, alert.id),
            eq(pushDeliveries.severity, alert.severity),
          ),
        );
      if ((tries?.value ?? 0) < MAX_TRIES * devices.length) continue;
    }
    await db
      .update(alerts)
      .set({ pushedSeverity: alert.severity })
      .where(eq(alerts.id, alert.id));
  }
}
