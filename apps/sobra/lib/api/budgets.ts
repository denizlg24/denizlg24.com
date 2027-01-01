import type {
  SobraBudgetDetail,
  SobraBudgetInput,
  SobraBudgetPatch,
  SobraBudgetSuggestion,
  SobraBudgets,
} from "@repo/schemas/sobra";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  budgetCategories,
  budgets,
  categories,
  type MemberRow,
} from "@/db/schema";
import { forgetAlerts } from "@/lib/alerts";
import {
  budgetStatuses,
  monthBills,
  monthRule,
  openBook,
  periodInfo,
  totals,
} from "@/lib/book";
import { roundLimit, sumSpent } from "@/lib/money/budgets";
import { todayIn } from "@/lib/money/dates";
import { periodOf, recentPeriods, within } from "@/lib/money/periods";
import { Refusal } from "@/lib/session";

export async function listBudgets(member: MemberRow): Promise<SobraBudgets> {
  const book = await openBook(member);
  const statuses = budgetStatuses(book);
  const sums = totals(book, statuses);
  return {
    period: periodInfo(book),
    budgets: statuses,
    otherSpentMinor: sums.otherSpentMinor,
    unconverted: book.unconverted,
    total: {
      afterBillsMinor: sums.leftMinor - sums.billsMinor,
      billsMinor: sums.billsMinor,
      availableMinor: sums.availableMinor,
      spentMinor: sums.spentMinor,
      leftMinor: sums.leftMinor,
      forecastMinor: sums.forecastMinor,
    },
  };
}

export async function budgetDetail(
  member: MemberRow,
  id: string,
): Promise<SobraBudgetDetail> {
  const book = await openBook(member);
  const budget = budgetStatuses(book).find((status) => status.id === id);
  if (!budget) throw new Refusal(404, "not_found");
  const mine = new Set(budget.categories.map((category) => category.id));
  const spends = book.spends.filter(
    (spend) =>
      spend.categoryId !== null &&
      mine.has(spend.categoryId) &&
      within(book.period, spend.date),
  );
  const shops = [...Map.groupBy(spends, (spend) => spend.shop)]
    .map(([shop, visits]) => ({
      shop,
      visits: visits.length,
      spentMinor: visits.reduce((total, visit) => total + visit.spentMinor, 0),
    }))
    .sort((left, right) => right.spentMinor - left.spentMinor);
  return {
    period: periodInfo(book),
    budget,
    shops,
    bills: monthBills(book)
      .filter((bill) => bill.categoryId !== null && mine.has(bill.categoryId))
      .map((bill) => ({
        id: bill.recurringId,
        name: bill.name,
        date: bill.date,
        amountMinor: bill.amountMinor,
      })),
  };
}

type Writer = Pick<typeof db, "delete" | "insert" | "select">;

async function claim(
  tx: Writer,
  subject: string,
  budgetId: string,
  categoryIds: readonly string[],
) {
  const ids = [...new Set(categoryIds)];
  const known = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(
      and(
        eq(categories.subject, subject),
        eq(categories.kind, "spending"),
        inArray(categories.id, ids),
      ),
    );
  if (known.length !== ids.length) throw new Refusal(400, "unknown_category");
  const taken = await tx
    .select({ budgetId: budgetCategories.budgetId })
    .from(budgetCategories)
    .where(inArray(budgetCategories.categoryId, ids));
  if (taken.some((row) => row.budgetId !== budgetId)) {
    throw new Refusal(409, "category_taken");
  }
  await tx
    .delete(budgetCategories)
    .where(eq(budgetCategories.budgetId, budgetId));
  await tx
    .insert(budgetCategories)
    .values(ids.map((categoryId) => ({ categoryId, budgetId })));
}

export async function addBudgets(
  member: MemberRow,
  inputs: readonly SobraBudgetInput[],
) {
  const start = periodOf(
    await monthRule(member),
    todayIn(member.timezone),
  ).start;
  await db.transaction(async (tx) => {
    for (const { categoryIds, ...input } of inputs) {
      const [row] = await tx
        .insert(budgets)
        .values({ ...input, subject: member.subject, startDate: start })
        .returning({ id: budgets.id });
      if (!row) throw new Error("budget_missing");
      await claim(tx, member.subject, row.id, categoryIds);
    }
  });
}

export async function editBudget(
  member: MemberRow,
  id: string,
  patch: SobraBudgetPatch,
) {
  const { categoryIds, ...plain } = patch;
  // New terms start now. Reaching back would turn a raise into savings.
  const changes =
    patch.limitMinor !== undefined ||
    patch.rollover !== undefined ||
    categoryIds !== undefined;
  const book = changes ? await openBook(member) : null;
  const now = book && budgetStatuses(book).find((status) => status.id === id);
  const set = {
    ...plain,
    ...(book && now
      ? {
          startDate: book.period.start,
          openingMinor:
            (patch.rollover ?? now.rollover) === "none" ? 0 : now.carryMinor,
        }
      : {}),
  };
  await db.transaction(async (tx) => {
    const own = await tx.query.budgets.findFirst({
      where: and(eq(budgets.id, id), eq(budgets.subject, member.subject)),
    });
    if (!own) throw new Refusal(404, "not_found");
    if (Object.keys(set).length > 0) {
      await tx.update(budgets).set(set).where(eq(budgets.id, id));
    }
    if (categoryIds) await claim(tx, member.subject, id, categoryIds);
  });
}

export async function removeBudget(subject: string, id: string) {
  const rows = await db
    .delete(budgets)
    .where(and(eq(budgets.id, id), eq(budgets.subject, subject)))
    .returning({ id: budgets.id });
  if (rows.length === 0) throw new Refusal(404, "not_found");
  await forgetAlerts(subject, id);
}

/** Below this a budget is not worth anyone's attention. */
const WORTH_MINOR = 10_00;

/** One per category no budget covers, from what the last months cost. */
export async function suggestBudgets(
  member: MemberRow,
): Promise<SobraBudgetSuggestion[]> {
  const book = await openBook(member);
  const covered = new Set(
    book.budgets.flatMap((budget) => budget.categories.map(({ id }) => id)),
  );
  // Only whole months: half of one would halve every average.
  const months = recentPeriods(book.month, book.today, 4)
    .slice(0, -1)
    .filter((month) => book.since !== null && month.start >= book.since);
  const spans = months.length > 0 ? months : [book.period];
  const rows = await db
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(
      and(
        eq(categories.subject, member.subject),
        eq(categories.kind, "spending"),
      ),
    );
  return rows
    .filter((category) => !covered.has(category.id))
    .flatMap((category) => {
      const spends = book.spends.filter(
        (spend) => spend.categoryId === category.id,
      );
      const averageMinor = Math.round(
        spans.reduce((total, span) => total + sumSpent(spends, span), 0) /
          spans.length,
      );
      const spentMinor = sumSpent(spends, book.period);
      const billsMinor = monthBills(book)
        .filter((b) => b.categoryId === category.id)
        .reduce((sum, b) => sum + b.amountMinor, 0);
      const target = Math.max(averageMinor, spentMinor + billsMinor);
      return target < WORTH_MINOR
        ? []
        : [
            {
              name: category.name,
              categoryIds: [category.id],
              limitMinor: roundLimit(target),
              spentMinor,
              billsMinor,
              averageMinor,
            },
          ];
    })
    .sort((left, right) => right.averageMinor - left.averageMinor);
}
