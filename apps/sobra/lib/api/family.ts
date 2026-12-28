import type { SobraFamily } from "@repo/schemas/sobra";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { accounts, type MemberRow, members } from "@/db/schema";
import { budgetStatuses, openBook, totals } from "@/lib/book";

/**
 * What each person chose to show. Shops, categories and budgets never leave
 * their own account: this returns totals only, whoever asks.
 */
export async function family(me: MemberRow): Promise<SobraFamily> {
  const everyone = await db.select().from(members).orderBy(members.createdAt);
  const people = await Promise.all(
    everyone.map(async (person) => {
      const self = person.subject === me.subject;
      const shared = await db
        .select({
          name: accounts.name,
          balanceMinor: accounts.balanceMinor,
          currency: accounts.currency,
        })
        .from(accounts)
        .where(
          and(
            eq(accounts.subject, person.subject),
            eq(accounts.shared, true),
            eq(accounts.hidden, false),
          ),
        )
        .orderBy(accounts.name);
      return {
        subject: person.subject,
        name: person.name,
        me: self,
        currency: person.currency,
        budget: self || person.shareLeft ? await summary(person) : null,
        accounts: shared,
      };
    }),
  );
  return {
    people: people.sort((left, right) => Number(right.me) - Number(left.me)),
  };
}

async function summary(person: MemberRow) {
  const book = await openBook(person);
  const statuses = budgetStatuses(book);
  if (statuses.length === 0) return null;
  const sums = totals(book, statuses);
  return {
    leftMinor: sums.leftMinor,
    spentMinor: sums.spentMinor,
    availableMinor: sums.availableMinor,
    forecastMinor: sums.forecastMinor,
    endsOn: book.period.end,
  };
}
