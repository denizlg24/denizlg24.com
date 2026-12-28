import { eq } from "drizzle-orm";

import { db } from "@/db";
import { recurring } from "@/db/schema";
import { type BillFinder, gatewayBillFinder } from "@/lib/ai/bills";
import { reason } from "@/lib/log";
import {
  type DetectedRule,
  detectedRule,
  recurringCandidates,
  steadyBeat,
} from "@/lib/money/detect";
import { money } from "@/lib/money/format";
import { Refusal } from "@/lib/session";
import { askable } from "./categorise";
import { historyStart, spokenFor, steadyPayments } from "./reconcile";

const rulesHeld = (subject: string) =>
  db.select().from(recurring).where(eq(recurring.subject, subject));

export async function askForBills(
  subject: string,
  today: string,
  finder: BillFinder | null = gatewayBillFinder(),
): Promise<DetectedRule[]> {
  if (!finder) throw new Refusal(503, "finder_unavailable");
  const [rows, held] = await Promise.all([
    steadyPayments(subject, historyStart(today)),
    rulesHeld(subject),
  ]);
  const details = new Map(rows.map((row) => [row.id, row.detail]));
  const candidates = recurringCandidates(
    rows.filter((row) => !row.recurringId && !spokenFor(held, row)),
    today,
  );
  const asked = candidates.flatMap(({ id, payments }) => {
    const last = payments.at(-1);
    const text =
      last && askable({ shop: last.shop, detail: details.get(last.id) ?? "" });
    if (!last || !text) return [];
    const steady = steadyBeat(payments, today);
    return [
      {
        id,
        text,
        direction: last.amountMinor < 0 ? ("out" as const) : ("in" as const),
        payments: payments
          .slice(-14)
          .map(
            (payment) =>
              `${payment.date} ${money(Math.abs(payment.amountMinor), payment.currency, { cents: true })}`,
          ),
        ...(steady && { steady }),
      },
    ];
  });
  if (asked.length === 0) return [];
  const verdicts = await finder(asked, today).catch((error: unknown) => {
    console.warn("[ai] the bill finder did not answer:", reason(error));
    throw new Refusal(503, "finder_unavailable");
  });
  return candidates.flatMap((candidate) => {
    const rules = (verdicts.get(candidate.id) ?? []).flatMap(
      (verdict) => detectedRule(candidate, verdict, today) ?? [],
    );
    return rules.slice(0, 1);
  });
}

/** All wait for the member's yes. Call it in the member's turn. */
export async function saveBills(
  subject: string,
  rules: readonly DetectedRule[],
): Promise<number> {
  const held = await rulesHeld(subject);
  const fresh = rules.filter(
    (rule) =>
      !held.some(
        (known) =>
          known.shopKey === rule.shopKey && known.direction === rule.direction,
      ),
  );
  if (fresh.length === 0) return 0;
  // A budget month can only start with one salary.
  const salary = held.some((rule) => rule.salary)
    ? undefined
    : fresh
        .filter((rule) => rule.salary)
        .toSorted((one, other) => other.amountMinor - one.amountMinor)[0];
  await db.insert(recurring).values(
    fresh.map((rule) => ({
      subject,
      name: rule.name,
      direction: rule.direction,
      amountMinor: rule.amountMinor,
      currency: rule.currency,
      cadence: rule.cadence,
      anchorDate: rule.anchorDate,
      accountId: rule.accountId,
      shopKey: rule.shopKey,
      status: "suggested" as const,
      found: true,
      salary: rule === salary,
    })),
  );
  return fresh.length;
}
