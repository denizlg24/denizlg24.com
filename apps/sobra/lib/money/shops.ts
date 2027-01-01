import type { SobraBudgetStatus } from "@repo/schemas/sobra";
import { addDays } from "./dates";
import { money } from "./format";
import { shopKey } from "./identity";
import { median } from "./recurring";

type Purchase = {
  id: string;
  shop: string;
  categoryId: string | null;
  bill: boolean;
  spentMinor: number;
  date: string;
};
export function shopBriefs(
  spends: Purchase[],
  budgets: SobraBudgetStatus[],
  today: string,
  currency: string,
  unconverted: number,
) {
  const start = addDays(today, -119);
  const purchases = spends.filter(
    (p) =>
      p.date >= start &&
      p.date <= today &&
      p.spentMinor > 0 &&
      !p.bill &&
      p.categoryId,
  );
  const show = (amount: number) => money(amount, currency, { cents: true });
  return [...Map.groupBy(purchases, (p) => shopKey(p.shop)).values()]
    .sort((a, b) => b.length - a.length)
    .slice(0, 150)
    .flatMap((rows) => {
      const latest = rows.sort((a, b) => b.date.localeCompare(a.date))[0];
      if (!latest) return [];
      const budget = budgets.find((b) =>
        b.categories.some((c) => c.id === latest.categoryId),
      );
      const usual = show(median(rows.map((p) => p.spentMinor)));
      const detail = budget
        ? `${budget.name} · ${show(Math.abs(budget.afterBillsMinor))} ${budget.afterBillsMinor < 0 ? "short" : "left"} after bills`
        : "No budget";
      return [
        {
          name: latest.shop,
          body: `${detail}. ${rows.length === 1 ? "Last purchase" : "Usual purchase"} ${usual}.${unconverted ? " Missing exchange rates." : ""}`,
          href: budget ? `/budgets/${budget.id}` : `/payments/${latest.id}`,
        },
      ];
    });
}
