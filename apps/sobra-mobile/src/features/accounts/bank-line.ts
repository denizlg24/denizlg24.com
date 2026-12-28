import type { SobraConnection } from "@repo/schemas/sobra";
import { localDay, longDay, moment } from "@/lib/dates";

export const accessEnds = (bank: SobraConnection) =>
  bank.accessUntil
    ? longDay(localDay(new Date(bank.accessUntil)), localDay())
    : null;

export const needsRenewal = (bank: SobraConnection) =>
  bank.status === "expired" || bank.status === "expiring";

/** The one thing worth knowing about a bank now. */
export function bankLine(bank: SobraConnection): {
  text: string;
  wrong: boolean;
} {
  if (bank.status === "expired") return { text: "Access ended", wrong: true };
  if (bank.status === "expiring") {
    return { text: `Access ends ${accessEnds(bank)}`, wrong: true };
  }
  if (bank.syncing) return { text: "Syncing", wrong: false };
  if (bank.status === "failing") return { text: "Did not sync", wrong: true };
  return {
    text: bank.syncedAt ? `Synced ${moment(bank.syncedAt)}` : "Not synced yet",
    wrong: false,
  };
}
