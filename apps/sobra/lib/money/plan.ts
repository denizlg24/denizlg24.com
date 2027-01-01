import type { SobraRecurringList } from "@repo/schemas/sobra";
import { addDays, daysBetween } from "./dates";
import { graceDays, type Occurrence } from "./recurring";

export function spendingPlan(
  sums: {
    spentMinor: number;
    leftMinor: number;
    billsMinor: number;
    forecastMinor: number;
  },
  budgeted: boolean,
  incomeMinor: number,
  expectedIncomeMinor: number,
  billCount: number,
) {
  return {
    afterBillsMinor: budgeted ? sums.leftMinor - sums.billsMinor : null,
    expectedIncomeMinor,
    everydayMinor: sums.forecastMinor - sums.spentMinor - sums.billsMinor,
    projectedNetMinor: incomeMinor + expectedIncomeMinor - sums.forecastMinor,
    billCount,
  };
}

export function schedule(
  slots: Occurrence[],
  start: string,
  today: string,
): SobraRecurringList["schedule"] {
  return slots.flatMap(
    ({ rule, date, paid }): SobraRecurringList["schedule"] => {
      const stale = date < addDays(today, -graceDays(rule.cadence));
      if (date < start && (paid || stale)) return [];
      const outgoing = rule.direction === "out";
      return [
        {
          id: rule.id,
          date,
          paymentId: paid?.id ?? null,
          amountMinor: paid ? Math.abs(paid.amountMinor) : rule.amountMinor,
          status: paid
            ? outgoing
              ? "paid"
              : "received"
            : stale
              ? "unmatched"
              : date < today
                ? "late"
                : date === today
                  ? "due"
                  : "expected",
        },
      ];
    },
  );
}

// Spread only the flexible part. Carry overdue charges into the first future
// point and round cumulative amounts so the last point always reconciles.
export function projection(
  today: string,
  end: string,
  spent: number,
  everyday: number,
  bills: readonly { date: string; amountMinor: number }[],
) {
  const days = daysBetween(today, end);
  return (date: string) => {
    if (date < today || date > end) return null;
    if (date === today) return spent;
    const due = bills.reduce(
      (sum, b) => sum + (b.date <= date ? b.amountMinor : 0),
      0,
    );
    return (
      spent + due + Math.round((everyday * daysBetween(today, date)) / days)
    );
  };
}
